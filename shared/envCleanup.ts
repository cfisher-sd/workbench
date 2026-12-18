// Cleaning up one environment from its card: what that does, and what says it's still in use. Things
// that would lose work or cut someone off (Claude mid-turn or waiting on you, uncommitted work in a
// worktree that would go) stop it outright; things worth a second look (Claude open, work not merged or
// pushed, a server or tests running) ask first, and Clean up anyway goes ahead.

import type { Session } from './agents.ts';

export interface EnvCleanupAgent {
  session: Pick<Session, 'id' | 'title' | 'ticket' | 'status' | 'terminal' | 'activity' | 'activityNote' | 'pr' | 'branch'>;
  /** Why its work is over, and whether that's sure (see sessionDone); null when it isn't. */
  done: { why: string; sure: boolean } | null;
  /** Uncommitted files that are its work (in a checkout, Unity's own churn isn't); null when unread. */
  uncommitted: string[] | null;
  /** Its branch's commits not in the base; null when unread. */
  ahead: number | null;
  /** Its commits not on origin/<branch>: null when unread, 'never' when it was never pushed. */
  unpushed: number | 'never' | null;
}

export interface EnvCleanupInput {
  name: string;
  /** A checkout of yours (it stays), or an agent's worktree (it goes). */
  kind: 'checkout' | 'worktree';
  /** Tracked files changed in it (a checkout's, beside any agent's work there). */
  changes: number | null;
  server: { by: 'workbench' | 'rider' | 'other' } | null;
  /** A run of its server building or starting here. */
  serverStarting: boolean;
  testsRunning: boolean;
  /** The agents there: a worktree's own, or the ones working in a checkout. */
  agents: EnvCleanupAgent[];
}

export interface EnvCleanupCheck {
  /** What cleaning it up does, in order. Empty: nothing to clean up. */
  does: string[];
  /** In use: it can't be cleaned up until these are dealt with. */
  stops: string[];
  /** Worth a second look: it's cleaned up only when you say so anyway. */
  asks: string[];
}

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const list = (files: readonly string[]) => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''}`;

/** What cleaning up the environment does, and what stops it or asks first. */
export function envCleanup(e: EnvCleanupInput): EnvCleanupCheck {
  const does: string[] = [];
  const stops: string[] = [];
  const asks: string[] = [];

  if (e.testsRunning) {
    does.push('Stops its tests.');
    asks.push('Its tests are running.');
  }
  if (e.server || e.serverStarting) {
    does.push('Stops its server.');
    asks.push(e.server ? `Its server is running (${e.server.by === 'workbench' ? 'started here' : e.server.by === 'rider' ? 'started in Rider' : 'started outside Workbench'}).` : 'Its server is building and starting.');
  }

  for (const a of e.agents) {
    const s = a.session;
    const who = s.ticket ?? `“${s.title}”`;
    if (s.status === 'creating') {
      stops.push(`${who}’s agent is still being set up.`);
      continue;
    }
    if (s.terminal && s.activity === 'working') stops.push(`${who}’s Claude is working. Let it finish its turn, or stop it.`);
    else if (s.terminal && s.activity === 'needs-you') stops.push(`${who}’s Claude is waiting on you${s.activityNote ? ` (${s.activityNote})` : ''}. Answer it first.`);
    else if (s.terminal) asks.push(`${who}’s Claude is open: its last turn may have asked you something. It’s closed (the conversation is saved).`);

    const dirty = a.uncommitted;
    if (e.kind === 'worktree') {
      if (dirty === null) stops.push(`${who}’s uncommitted changes couldn’t be read.`);
      else if (dirty.length > 0) stops.push(`${who}’s worktree has ${n(dirty.length, 'uncommitted change')} (${list(dirty)}). Commit or drop them first: removing it would lose them.`);
    } else if (dirty && dirty.length > 0) {
      stops.push(`${who}’s agent has ${n(dirty.length, 'uncommitted change')} in ${e.name} (${list(dirty)}). Ask it to commit, or drop them, first.`);
    }

    const merged = s.pr?.state === 'MERGED' || a.ahead === 0;
    if (s.pr?.state === 'OPEN') asks.push(`${who}’s pull request #${s.pr.number} is still open.`);
    else if (!a.done && !merged) asks.push(`${who}’s work isn’t done: ${a.ahead ? `${n(a.ahead, 'commit')} not merged` : 'nothing says it’s finished'} (its branch is kept).`);
    if (!merged && a.ahead && a.unpushed === 'never') asks.push(`${who}’s branch ${s.branch} was never pushed: its commits are only here (the branch is kept).`);
    else if (!merged && typeof a.unpushed === 'number' && a.unpushed > 0) asks.push(`${who}’s branch has ${n(a.unpushed, 'commit')} not pushed (the branch is kept).`);

    const closes = s.terminal ? 'closes its Claude (the conversation is saved), ' : '';
    if (e.kind === 'worktree') does.push(`${who}’s agent is finished: ${closes}its worktree removed, its branch deleted if merged (else kept), the session forgotten.`);
    else if (a.done?.sure) does.push(`${who}’s agent is finished (${a.done.why}): ${closes}the session forgotten. ${e.name} stays as it is.`);
    else does.push(`${who}’s agent leaves ${e.name}: ${closes}it’s parked, keeping its branch, commits, PR and conversation (Resume makes it a worktree).`);
  }

  if (e.kind === 'checkout' && e.changes && e.agents.length === 0) asks.push(`${e.name} has ${n(e.changes, 'changed file')}: they stay as they are (see Lingering).`);
  return { does, stops, asks };
}
