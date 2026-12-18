// Cleaning out old environments: an audit of the agent sessions and worktrees that look dead (their PR
// merged or closed, their ticket or work item done, their folder gone, nothing touched in weeks), each with
// what cleaning it does, whether it's ticked by default, and what stops it. The server works the audit
// out afresh before cleaning anything, so only what's still listed (and not stopped) is touched.

import type { Repo, Session, WorktreeInfo } from './agents.ts';
import type { Item } from './items.ts';
import type { JiraTicket } from './jira.ts';
import { ticketStage } from './work.ts';

/**
 * - `finish`: Claude closed if it's running, the session forgotten, its worktree removed and its branch
 *   deleted if merged (a checkout an agent worked in is never removed).
 * - `forget`: only the session goes (it has no folder: parked, failed, or its worktree is gone).
 * - `remove-worktree`: a worktree no session works in; its branch goes only if merged.
 * - `prune`: `git worktree prune` for worktrees whose folder is gone.
 */
export type CleanupAction = 'finish' | 'forget' | 'remove-worktree' | 'prune';

export interface CleanupEntry {
  /** session:<id>, worktree:<repoId>:<path> or prune:<repoId>. */
  key: string;
  action: CleanupAction;
  repoId: string;
  sessionId: string | null;
  path: string | null;
  branch: string | null;
  title: string;
  /** Why it looks dead. */
  why: string;
  /** What cleaning it does. */
  does: string;
  /** Sure it's done: ticked to start with. */
  suggested: boolean;
  /** Why it can't be cleaned now, or null. */
  blocked: string | null;
}

export interface CleanupAudit {
  entries: CleanupEntry[];
  /** Repos whose worktrees couldn't be read: nothing of theirs is judged. */
  errors: { repoId: string; error: string }[];
}

export interface CleanupInput {
  sessions: readonly Session[];
  repos: readonly Pick<Repo, 'id' | 'name' | 'path' | 'worktreeRoot'>[];
  /** Each repo's worktrees, each marked with the session working there. */
  worktrees: readonly { repoId: string; error: string | null; worktrees: readonly WorktreeInfo[] }[];
  ticket: (key: string) => Pick<JiraTicket, 'status' | 'category' | 'missing'> | undefined;
  item: (id: string) => Pick<Item, 'kind' | 'status'> | undefined;
  /** Worktrees something else of Workbench's uses (a local PR review's). */
  inUse: readonly string[];
  now: Date;
  /** Untouched this many days, a session still open is listed (not ticked). */
  staleDays?: number;
}

const DAY = 86_400_000;
const trim = (p: string) => p.replace(/\/+$/, '');

/** Where a repo's factory puts its worktrees (see worktreePath). */
export function factoryFolder(repo: Pick<Repo, 'path' | 'worktreeRoot'>): string {
  return trim(repo.worktreeRoot.trim() || `${trim(repo.path)}-worktrees`);
}

/** Why a session's work is over, and whether that's sure (merged, done) or only likely (closed, in QA). */
export function sessionDone(
  s: Pick<Session, 'pr' | 'ticket' | 'itemId'>,
  o: { ticket?: Pick<JiraTicket, 'status' | 'category' | 'missing'>; item?: Pick<Item, 'kind' | 'status'>; worktree?: Pick<WorktreeInfo, 'merged' | 'changes'> | null },
): { why: string; sure: boolean } | null {
  if (s.pr?.state === 'MERGED') return { why: `PR #${s.pr.number} is merged`, sure: true };
  const open = s.pr?.state === 'OPEN';
  const t = o.ticket && !o.ticket.missing ? o.ticket : undefined;
  if (t?.category === 'done') return { why: `its ticket is ${t.status}`, sure: !open };
  if (o.item?.kind === 'task' && o.item.status === 'done') return { why: 'its work item is done', sure: !open };
  const w = o.worktree;
  if (w?.merged && w.changes === 0) return { why: w.merged === 'remote-gone' ? 'its remote branch was deleted' : 'its branch has nothing beyond the base', sure: !open };
  if (s.pr?.state === 'CLOSED') return { why: `PR #${s.pr.number} was closed without merging`, sure: false };
  if (t && ticketStage(t) === 'qa') return { why: `its ticket is in ${t.status}`, sure: false };
  return null;
}

function days(from: string | null, now: Date): number {
  const t = from ? Date.parse(from) : NaN;
  return Number.isFinite(t) ? Math.floor((now.getTime() - t) / DAY) : 0;
}

/** What looks dead among the agents and worktrees, sessions first. */
export function auditCleanup(input: CleanupInput): CleanupAudit {
  const staleDays = input.staleDays ?? 14;
  const entries: CleanupEntry[] = [];
  const errors = input.worktrees.flatMap((d) => (d.error ? [{ repoId: d.repoId, error: d.error }] : []));
  const read = new Map(input.worktrees.filter((d) => !d.error).map((d) => [d.repoId, d.worktrees]));
  const inUse = new Set(input.inUse.map(trim));
  const checkouts = new Set(input.repos.map((r) => trim(r.path)));

  for (const s of input.sessions) {
    if (s.kind !== 'agent' || s.status === 'creating') continue;
    const base = { key: `session:${s.id}`, repoId: s.repoId, sessionId: s.id, path: s.worktree, branch: s.branch || null, title: s.ticket ? `${s.ticket} · ${s.title}` : s.title };
    const working = s.terminal && s.activity === 'working' ? 'Claude is working' : s.terminal && s.activity === 'needs-you' ? 'Claude is waiting on you' : null;
    if (s.status === 'failed') {
      entries.push({ ...base, action: 'forget', why: 'it failed to start', does: 'Forgets the session.', suggested: true, blocked: null });
      continue;
    }
    const inCheckout = s.inPlace || checkouts.has(trim(s.worktree));
    const list = read.get(s.repoId);
    const w = list?.find((x) => x.sessionId === s.id) ?? null;
    // Its own worktree, as git sees it; unknown when its repo couldn't be read.
    const gone = !s.parked && !inCheckout && list !== undefined && (!w || w.prunable);
    if (gone) {
      entries.push({ ...base, action: 'forget', why: 'its worktree is gone', does: 'Forgets the session (its branch and conversation stay).', suggested: !working, blocked: working });
      continue;
    }
    const done = sessionDone(s, { ticket: s.ticket ? input.ticket(s.ticket) : undefined, item: s.itemId ? input.item(s.itemId) : undefined, worktree: inCheckout ? null : w });
    const idle = days(s.activityAt && s.activityAt > s.updatedAt ? s.activityAt : s.updatedAt, input.now);
    const stale = !done && !s.terminal && idle >= staleDays ? `untouched for ${idle} days${s.pr?.state === 'OPEN' ? ` (PR #${s.pr.number} still open)` : ''}` : null;
    if (!done && !stale) continue;
    const why = done?.why ?? stale!;
    const closes = s.terminal ? 'Closes Claude (the conversation is saved), then f' : 'F';
    if (s.parked) {
      entries.push({ ...base, path: null, action: 'forget', why, does: 'Forgets the parked session (it has no folder; its branch and conversation stay).', suggested: done?.sure === true, blocked: null });
    } else if (inCheckout) {
      entries.push({ ...base, action: 'finish', why, does: `${closes}orgets the session. The checkout stays as it is.`, suggested: done?.sure === true && !working, blocked: working });
    } else {
      const blocked = working ?? (w!.locked ? 'its worktree is locked' : w!.changes === null ? 'its worktree’s changes couldn’t be read' : w!.changes > 0 ? `${w!.changes} uncommitted change${w!.changes === 1 ? '' : 's'}` : null);
      entries.push({ ...base, action: 'finish', why, does: `${closes}orgets the session and removes its worktree; its branch goes too if merged.`, suggested: done?.sure === true && !blocked, blocked });
    }
  }

  for (const repo of input.repos) {
    const list = read.get(repo.id);
    if (!list) continue;
    const folder = factoryFolder(repo);
    const prunable = list.filter((w) => w.prunable && !w.main);
    if (prunable.length > 0) {
      entries.push({
        key: `prune:${repo.id}`,
        action: 'prune',
        repoId: repo.id,
        sessionId: null,
        path: null,
        branch: null,
        title: `${repo.name}: ${prunable.length} worktree${prunable.length === 1 ? '' : 's'} whose folder is gone`,
        why: prunable.map((w) => trim(w.path).split('/').pop()).join(', '),
        does: 'Tidies git’s list of worktrees (git worktree prune). Branches stay.',
        suggested: true,
        blocked: null,
      });
    }
    for (const w of list) {
      // Only the factory's own: worktrees you made yourself elsewhere are yours.
      if (w.main || w.prunable || w.sessionId || inUse.has(trim(w.path)) || !trim(w.path).startsWith(`${folder}/`)) continue;
      const merged = w.merged !== null;
      const blocked = w.locked ? 'it’s locked' : w.changes === null ? 'its changes couldn’t be read' : w.changes > 0 ? `${w.changes} uncommitted change${w.changes === 1 ? '' : 's'}` : null;
      const ahead = w.ahead ? `${w.ahead} commit${w.ahead === 1 ? '' : 's'} not merged` : 'not merged';
      entries.push({
        key: `worktree:${repo.id}:${w.path}`,
        action: 'remove-worktree',
        repoId: repo.id,
        sessionId: null,
        path: w.path,
        branch: w.branch,
        title: trim(w.path).split('/').pop() ?? w.path,
        why: `no session works here; ${merged ? (w.merged === 'remote-gone' ? 'its remote branch was deleted' : 'nothing beyond the base') : ahead}`,
        does: merged ? 'Removes the worktree and its branch.' : 'Removes the worktree; its branch stays, with its commits.',
        suggested: merged && !blocked,
        blocked,
      });
    }
  }
  return { entries, errors };
}
