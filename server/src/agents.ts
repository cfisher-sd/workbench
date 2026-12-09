// Agents sessions: each a branch and worktree made from a repo's host checkout, plus the Claude Code
// session that works in it. Creating one runs in the background (a big repo's checkout takes minutes);
// the session shows its step meanwhile. Kept in the sessions table.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { branchName, cleanDirs, isValidBranch, worktreePath, type Activity, type AgentSettings, type Repo, type Session, type WorktreeInfo } from '../../shared/agents.ts';
import type { Db } from './db.ts';
import { GitError, realPath, type Git } from './git.ts';
import type { TerminalHost } from './pty.ts';
import { HOOK_EVENTS, writeLauncher, type HookEvent } from './terminal.ts';

export class AgentError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface NewSession {
  repoId: string;
  title: string;
  ticket?: string | null;
  branch?: string;
  dirs?: string[];
  itemId?: string | null;
  workItemId?: string | null;
  /** Written once the branch, worktree and folders are known. */
  prompt: (s: Omit<Session, 'prompt'>) => string;
}

interface Row {
  id: string;
  claude_id: string;
  title: string;
  repo_id: string;
  branch: string;
  worktree: string;
  dirs: string;
  item_id: string | null;
  work_item_id: string | null;
  ticket: string | null;
  prompt: string;
  status: Session['status'];
  note: string | null;
  started_at: string | null;
  created_at: string;
  updated_at: string;
}

function fromRow(r: Row): Session {
  let dirs: string[] = [];
  try {
    dirs = cleanDirs(JSON.parse(r.dirs));
  } catch {
    // Treated as a full worktree.
  }
  return {
    id: r.id,
    claudeId: r.claude_id,
    title: r.title,
    repoId: r.repo_id,
    branch: r.branch,
    worktree: r.worktree,
    dirs,
    itemId: r.item_id,
    workItemId: r.work_item_id,
    ticket: r.ticket,
    prompt: r.prompt,
    status: r.status,
    note: r.note,
    startedAt: r.started_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    terminal: false,
    activity: null,
    activityNote: null,
    activityAt: null,
  };
}

/** Claude Code's own environment variables: a claude started with them thinks it's inside another one. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_)/.test(k)) env[k] = v;
  }
  return env;
}

export class AgentService {
  private sessions: Session[] = [];
  private readonly creating = new Set<Promise<void>>();
  /** Each running terminal's hook token: only that session's Claude can report its state. */
  private readonly tokens = new Map<string, string>();
  private stopping = false;
  private readonly deps: {
    db: Db;
    dataDir: string;
    git: Git;
    terms: TerminalHost;
    port: number;
    settings: () => AgentSettings;
    onChange: (sessions: Session[]) => void;
    /** What runs as `claude`: tests use a stand-in. */
    claudeBin?: string;
    now?: () => Date;
  };

  constructor(deps: AgentService['deps']) {
    this.deps = deps;
  }

  private now(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  /** Reads the sessions. One that was being created when Workbench stopped is ready if its worktree made it, else failed. */
  load(): void {
    this.sessions = this.deps.db.all<Row>('SELECT * FROM sessions ORDER BY created_at').map(fromRow);
    for (const s of this.sessions.filter((x) => x.status === 'creating')) {
      const ok = existsSync(s.worktree);
      this.write({ ...s, status: ok ? 'ready' : 'failed', note: ok ? null : 'Workbench stopped while making the worktree. Remove this session and start again.' });
    }
  }

  list(): Session[] {
    return this.sessions;
  }

  get(id: string): Session {
    const s = this.sessions.find((x) => x.id === id);
    if (!s) throw new AgentError(404, 'No such session.');
    return s;
  }

  repo(id: string): Repo {
    const r = this.deps.settings().repos.find((x) => x.id === id);
    if (!r) throw new AgentError(400, 'No such repo. Add it in Settings → Agents.');
    return r;
  }

  private write(s: Session): void {
    if (this.stopping) return;
    this.deps.db.run(
      `INSERT INTO sessions (id, claude_id, title, repo_id, branch, worktree, dirs, item_id, work_item_id, ticket, prompt, status, note, started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, status = excluded.status, note = excluded.note, started_at = excluded.started_at, updated_at = excluded.updated_at`,
      s.id, s.claudeId, s.title, s.repoId, s.branch, s.worktree, JSON.stringify(s.dirs), s.itemId, s.workItemId, s.ticket, s.prompt, s.status, s.note, s.startedAt, s.createdAt, s.updatedAt,
    );
    const i = this.sessions.findIndex((x) => x.id === s.id);
    this.sessions = i < 0 ? [...this.sessions, s] : this.sessions.map((x) => (x.id === s.id ? s : x));
    this.deps.onChange(this.sessions);
  }

  private patch(id: string, p: Partial<Session>): Session {
    const next = { ...this.get(id), ...p, updatedAt: this.now() };
    this.write(next);
    return next;
  }

  /** Starts making the worktree and returns at once; the session moves from creating to ready or failed. */
  create(input: NewSession): Session {
    const repo = this.repo(input.repoId);
    if (!repo.hostsWorktrees) throw new AgentError(400, `${repo.name} doesn’t make worktrees. Pick a repo that does, or turn it on in Settings → Agents.`);
    const title = input.title.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!title) throw new AgentError(400, 'A session needs a title.');
    const ticket = input.ticket && /^[A-Z][A-Z0-9]+-\d+$/.test(input.ticket) ? input.ticket : null;
    const branch = (input.branch?.trim() || branchName(repo.branchPrefix, ticket, title)).toLowerCase();
    if (!isValidBranch(branch)) throw new AgentError(400, `“${branch}” isn’t a branch name git takes.`);
    if (this.sessions.some((s) => s.branch === branch && s.repoId === repo.id)) throw new AgentError(409, `A session already uses ${branch}.`);
    const dirs = repo.sparse ? (input.dirs ? cleanDirs(input.dirs) : repo.defaultDirs) : [];
    if (repo.sparse && dirs.length === 0) throw new AgentError(400, 'Pick at least one folder for the sparse worktree.');
    const at = this.now();
    const base: Omit<Session, 'prompt'> = {
      id: randomUUID(),
      claudeId: randomUUID(),
      title,
      repoId: repo.id,
      branch,
      worktree: worktreePath(repo, branch),
      dirs,
      itemId: input.itemId ?? null,
      workItemId: input.workItemId ?? null,
      ticket,
      status: 'creating',
      note: 'Starting',
      startedAt: null,
      createdAt: at,
      updatedAt: at,
      terminal: false,
      activity: null,
      activityNote: null,
      activityAt: null,
    };
    const session: Session = { ...base, prompt: input.prompt(base) };
    this.write(session);
    const job = this.deps.git
      .addWorktree(repo, branch, session.worktree, dirs, (step) => this.patch(session.id, { note: step }))
      .then(
        () => {
          this.patch(session.id, { status: 'ready', note: null });
          // Claude starts on its own once the worktree is there.
          try {
            this.startTerminal(session.id);
          } catch (err) {
            this.patch(session.id, { activityNote: `Couldn’t start Claude: ${(err as Error).message}` });
          }
        },
        (err: Error) => void this.patch(session.id, { status: 'failed', note: err.message }),
      )
      .finally(() => this.creating.delete(job));
    this.creating.add(job);
    return session;
  }

  /** Waits for every worktree being made (tests, and shutdown). */
  async settled(): Promise<void> {
    await Promise.all([...this.creating]);
  }

  /**
   * Runs Claude Code for the session in a terminal Workbench owns: started with its prompt the first
   * time, resumed after. Does nothing if it's already running.
   */
  startTerminal(id: string, size?: { cols: number; rows: number }): Session {
    const s = this.get(id);
    if (this.deps.terms.has(id)) return s;
    if (s.status !== 'ready') throw new AgentError(400, s.status === 'creating' ? 'Its worktree isn’t ready yet.' : 'This session failed to start. Remove it and try again.');
    if (!existsSync(s.worktree)) throw new AgentError(400, `Its worktree is gone: ${s.worktree}`);
    const token = randomBytes(24).toString('hex');
    this.tokens.set(id, token);
    const script = writeLauncher({ dataDir: this.deps.dataDir, session: s, mode: this.deps.settings().permissionMode, port: this.deps.port, token, claudeBin: this.deps.claudeBin });
    this.deps.terms.spawn(
      id,
      { file: '/bin/zsh', args: [script], cwd: s.worktree, env: { ...cleanEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', WORKBENCH_SESSION: id }, cols: size?.cols, rows: size?.rows },
      (code) => {
        this.tokens.delete(id);
        // While Workbench stops, the database may already be closed; a restart forgets live state anyway.
        if (!this.stopping && this.sessions.some((x) => x.id === id)) {
          this.patch(id, { terminal: false, activity: null, activityNote: code === 0 || code === 129 ? 'Claude exited. Resume to carry on.' : `Claude exited (code ${code}). Resume to carry on.`, activityAt: this.now() });
        }
      },
    );
    // The first start sends the prompt, so Claude is working; a resume waits at the prompt for you.
    return this.patch(id, { terminal: true, activity: s.startedAt ? null : 'working', activityNote: null, activityAt: this.now(), startedAt: s.startedAt ?? this.now() });
  }

  /** Interrupts what Claude is doing (Esc), leaving it running. */
  interrupt(id: string): void {
    if (!this.deps.terms.has(this.get(id).id)) throw new AgentError(400, 'Claude isn’t running.');
    this.deps.terms.write(id, '\x1b');
  }

  /** Ends Claude as closing its window would: the conversation is saved, and Resume picks it up. */
  closeTerminal(id: string): void {
    this.get(id);
    this.deps.terms.hangup(id);
  }

  /** A hook from the session's Claude Code. Unknown sessions and wrong tokens are refused. */
  hook(id: string, event: string, token: string, body: unknown): void {
    const want = this.tokens.get(id);
    if (!want || token.length !== want.length || !timingSafeEqual(Buffer.from(token), Buffer.from(want))) throw new AgentError(403, 'Bad hook token.');
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) throw new AgentError(404, 'Unknown hook.');
    const b = (body ?? {}) as { message?: unknown; notification_type?: unknown };
    const message = typeof b.message === 'string' ? b.message.slice(0, 300) : null;
    const set = (activity: Activity | null, note: string | null) => {
      const s = this.get(id);
      if (s.activity !== activity || s.activityNote !== note) this.patch(id, { activity, activityNote: note, activityAt: this.now() });
    };
    switch (event as HookEvent) {
      case 'UserPromptSubmit':
      case 'PostToolUse':
        return set('working', null);
      case 'Notification': {
        // Claude Code notifies for an approval it needs, and when it has waited a while for your input.
        const idle = b.notification_type === 'idle_prompt' || (message !== null && /waiting for your input/i.test(message));
        return idle ? set('idle', null) : set('needs-you', message ?? 'Claude needs you');
      }
      case 'Stop':
        return set('idle', null);
      case 'SessionEnd':
        return set(null, null);
    }
  }

  attach(id: string, listener: Parameters<TerminalHost['attach']>[1]) {
    this.get(id);
    return this.deps.terms.attach(id, listener);
  }

  /** Keystrokes from the page. */
  type(id: string, data: string): void {
    this.deps.terms.write(id, data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.deps.terms.resize(id, cols, rows);
  }

  /** Ends every terminal: Workbench is stopping. */
  async shutdown(): Promise<void> {
    this.stopping = true;
    await this.deps.terms.closeAll();
  }

  /**
   * Forgets a session. With `worktree`, removes its worktree too (refused with uncommitted changes), and
   * with `branch`, its branch (only if merged).
   */
  async remove(id: string, opts: { worktree: boolean; branch: boolean }): Promise<{ note: string | null }> {
    const s = this.get(id);
    if (s.status === 'creating') throw new AgentError(400, 'Wait until its worktree is made.');
    if (this.deps.terms.has(id)) throw new AgentError(400, 'Claude is still running. Close it first.');
    let note: string | null = null;
    if (opts.worktree && s.status === 'ready' && existsSync(s.worktree)) {
      try {
        const r = await this.deps.git.removeWorktree(this.repo(s.repoId), s.worktree, opts.branch);
        if (r.keptBranch) note = `Kept ${r.keptBranch}: it has commits that aren’t merged.`;
      } catch (err) {
        if (err instanceof GitError) throw new AgentError(err.status, err.message);
        throw err;
      }
    }
    this.deps.db.run('DELETE FROM sessions WHERE id = ?', id);
    this.sessions = this.sessions.filter((x) => x.id !== id);
    this.deps.onChange(this.sessions);
    // Its launcher, prompt and hook settings. Claude's own conversation (in ~/.claude) stays.
    rmSync(path.join(this.deps.dataDir, 'sessions', id), { recursive: true, force: true });
    return { note };
  }

  /** Every worktree of every repo, marked with the session working in it. */
  async worktrees(): Promise<{ repoId: string; error: string | null; worktrees: WorktreeInfo[] }[]> {
    const byPath = new Map(this.sessions.map((s) => [realPath(s.worktree), s.id]));
    return Promise.all(
      this.deps.settings().repos.map(async (repo) => {
        try {
          const list = await this.deps.git.inspect(repo);
          return { repoId: repo.id, error: null, worktrees: list.map((w) => ({ ...w, sessionId: byPath.get(realPath(w.path)) ?? null })) };
        } catch (err) {
          return { repoId: repo.id, error: (err as Error).message, worktrees: [] };
        }
      }),
    );
  }

  /** Removes a worktree from the Worktrees page. One a session works in goes through remove(). */
  async removeWorktree(repoId: string, dest: string, deleteBranch: boolean): Promise<{ note: string | null }> {
    if (this.sessions.some((s) => realPath(s.worktree) === realPath(dest))) throw new AgentError(400, 'A session works there. Remove the session instead.');
    try {
      const r = await this.deps.git.removeWorktree(this.repo(repoId), dest, deleteBranch);
      return { note: r.keptBranch ? `Kept ${r.keptBranch}: it has commits that aren’t merged.` : null };
    } catch (err) {
      if (err instanceof GitError) throw new AgentError(err.status, err.message);
      throw err;
    }
  }

  async prune(repoId: string): Promise<void> {
    await this.deps.git.prune(this.repo(repoId).path);
  }

  async fetch(repoId: string): Promise<void> {
    try {
      await this.deps.git.fetch(this.repo(repoId));
    } catch (err) {
      throw new AgentError(502, (err as Error).message);
    }
  }
}

/**
 * The Agents light: red while a session needs you (an approval or a question) or failed to start; green
 * when one has finished its turn, keyed by when, so the next finished turn lights it again.
 */
export function agentsSignal(sessions: readonly Session[]): { green: { key: string; text: string }[]; red: string | null } {
  const needs = sessions.find((s) => s.activity === 'needs-you');
  const failed = sessions.find((s) => s.status === 'failed');
  return {
    green: sessions.filter((s) => s.activity === 'idle').map((s) => ({ key: `idle:${s.id}@${s.activityAt}`, text: `${s.title}: Claude finished its turn` })),
    red: needs ? `${needs.title}: ${needs.activityNote ?? 'needs you'}` : failed ? `${failed.title}: ${failed.note ?? 'failed'}` : null,
  };
}
