// Agents sessions: each a branch and worktree made from a repo's host checkout, plus the Claude Code
// session that works in it; and chats, Claude Code in a folder with no branch. Creating one runs in the background (a big repo's checkout takes minutes);
// the session shows its step meanwhile. Kept in the sessions table.

import { lingerKind } from '../../shared/lingering.ts';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchName, claudeProjectDir, cleanDirs, holdsWorktree, isValidBranch, normalizePr, prRequest, worktreePath, type Activity, type AgentSettings, type BranchChanges, type PullRequest, type Repo, type Session, type WorktreeInfo } from '../../shared/agents.ts';
import type { Db } from './db.ts';
import { cleanEnv } from './exec.ts';
import { GitError, realPath, type Git } from './git.ts';
import { GitHubError, type GitHub } from './github.ts';
import type { Listener, Terminals } from './term.ts';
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
  /** Work directly in this repo's checkout (its id), on the branch there, instead of a new worktree. */
  inPlace?: string | null;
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
  ticket: string | null;
  prompt: string;
  status: Session['status'];
  note: string | null;
  started_at: string | null;
  created_at: string;
  updated_at: string;
  pr: string | null;
  kind: Session['kind'];
  day: string | null;
  in_place: number;
  parked: number;
}

function fromRow(r: Row): Session {
  let dirs: string[] = [];
  try {
    dirs = cleanDirs(JSON.parse(r.dirs));
  } catch {
    // Treated as a full worktree.
  }
  let pr: PullRequest | null = null;
  try {
    pr = r.pr ? normalizePr(JSON.parse(r.pr), r.updated_at) : null;
  } catch {
    // Read again from GitHub on the next refresh.
  }
  return {
    id: r.id,
    kind: r.kind === 'chat' ? 'chat' : 'agent',
    claudeId: r.claude_id,
    title: r.title,
    repoId: r.repo_id,
    branch: r.branch,
    worktree: r.worktree,
    inPlace: r.in_place === 1,
    parked: r.parked === 1,
    dirs,
    itemId: r.item_id,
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
    pr,
    day: r.day,
  };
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
    github: GitHub;
    terms: Terminals;
    port: number;
    settings: () => AgentSettings;
    onChange: (sessions: Session[]) => void;
    /** What runs as `claude`: tests use a stand-in. */
    claudeBin?: string;
    /** Where Claude Code keeps its conversations, a folder per working folder: ~/.claude/projects. */
    claudeProjects?: string;
    /** Standing rules for a session, given to Claude as an extra system prompt each time it starts. */
    standing?: (session: Session) => string | null;
    /** Each tool call a session's Claude finished: its PostToolUse hook's body (tool_name, tool_input, tool_response). */
    toolUsed?: (session: Session, body: { tool_name?: unknown; tool_input?: unknown; tool_response?: unknown }) => void;
    /** Its Claude finished a turn (Stop), or ended (SessionEnd). */
    turnEnded?: (session: Session) => void;
    now?: () => Date;
    /** How long Claude gets to end after a hang-up before it's told to quit, and again after that. */
    hangupMs?: number;
    /** Wraps a switch Workbench makes in a checkout itself, so it isn't taken for one of yours (EnvironmentService.ownSwitch). */
    ownSwitch?: <T>(dir: string, work: () => Promise<T>) => Promise<T>;
  };

  constructor(deps: AgentService['deps']) {
    this.deps = deps;
  }

  /** A switch of Workbench's own in the checkout at `dir` (see deps.ownSwitch). */
  private own<T>(dir: string, work: () => Promise<T>): Promise<T> {
    return this.deps.ownSwitch ? this.deps.ownSwitch(dir, work) : work();
  }

  private get hangupMs(): number {
    return this.deps.hangupMs ?? 3000;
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
    if (!r) throw new AgentError(400, 'No such checkout. Add it in a project’s environments.');
    return r;
  }

  private write(s: Session): void {
    if (this.stopping) return;
    this.deps.db.run(
      `INSERT INTO sessions (id, claude_id, title, repo_id, branch, worktree, dirs, item_id, ticket, prompt, status, note, started_at, created_at, updated_at, pr, kind, day, in_place, parked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, status = excluded.status, note = excluded.note, started_at = excluded.started_at, updated_at = excluded.updated_at, pr = excluded.pr,
         repo_id = excluded.repo_id, worktree = excluded.worktree, dirs = excluded.dirs, in_place = excluded.in_place, parked = excluded.parked`,
      s.id, s.claudeId, s.title, s.repoId, s.branch, s.worktree, JSON.stringify(s.dirs), s.itemId, s.ticket, s.prompt, s.status, s.note, s.startedAt, s.createdAt, s.updatedAt, s.pr ? JSON.stringify(s.pr) : null, s.kind, s.day, s.inPlace ? 1 : 0, s.parked ? 1 : 0,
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
    const place = input.inPlace ? this.repo(input.inPlace) : null;
    if (place) this.checkoutFree(place);
    else {
      if (!repo.hostsWorktrees) throw new AgentError(400, `${repo.name} has no worktree factory. Add one in its project’s environments, or start the agent in ${repo.name} itself.`);
      this.worktreeRoom(repo);
    }
    const title = input.title.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!title) throw new AgentError(400, 'A session needs a title.');
    const ticket = input.ticket && /^[A-Z][A-Z0-9]+-\d+$/.test(input.ticket) ? input.ticket : null;
    // A checkout whose agents stay on its branch (main, say): no branch of its own; which one it's on is
    // read as it starts (the base until then).
    const stay = place?.agentBranch === 'current';
    const branch = stay ? place!.base : (input.branch?.trim() || branchName(repo.branchPrefix, ticket, title)).toLowerCase();
    if (!isValidBranch(branch)) throw new AgentError(400, `“${branch}” isn’t a branch name git takes.`);
    if (!stay && this.sessions.some((s) => s.branch === branch && s.repoId === repo.id)) throw new AgentError(409, `A session already uses ${branch}.`);
    const dirs = !place && repo.sparse ? (input.dirs ? cleanDirs(input.dirs) : repo.defaultDirs) : [];
    if (!place && repo.sparse && dirs.length === 0) throw new AgentError(400, 'Pick at least one folder for the sparse worktree.');
    const at = this.now();
    const base: Omit<Session, 'prompt'> = {
      id: randomUUID(),
      kind: 'agent',
      claudeId: randomUUID(),
      title,
      repoId: place?.id ?? repo.id,
      branch,
      worktree: place ? place.path : worktreePath(repo, branch),
      inPlace: place !== null,
      parked: false,
      dirs,
      itemId: input.itemId ?? null,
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
      pr: null,
      day: null,
    };
    const session: Session = { ...base, prompt: input.prompt(base) };
    this.write(session);
    const step = (note: string) => void this.patch(session.id, { note });
    const making = stay
      ? this.deps.git.git(place!.path, ['branch', '--show-current']).then((b) => void (b.trim() && this.patch(session.id, { branch: b.trim() })))
      : place
      ? this.own(place.path, () => this.deps.git.workIn(place.path, branch, { base: place.base || repo.base }, step))
      : this.deps.git.addWorktree(repo, branch, session.worktree, dirs, step).then(async () => {
          // The factory's setup (npm ci, say), so its tests run there.
          if (!repo.setup) return;
          step(`Setting up: ${repo.setup}`);
          await this.deps.git.setup(session.worktree, repo.setup);
        });
    const job = making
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

  /** A chat: Claude Code in `folder`, with no branch or worktree of its own. Claude starts at once. */
  createChat(input: { title: string; folder: string; itemId: string | null; prompt: string; pr?: PullRequest | null; day?: string | null; addDirs?: string[] }): Session {
    const folder = input.folder.trim().replace(/(.)\/+$/, '$1');
    if (!folder.startsWith('/')) throw new AgentError(400, 'The folder must be a full path, starting with /.');
    let dir = false;
    try {
      dir = statSync(folder).isDirectory();
    } catch {
      // Not there.
    }
    if (!dir) throw new AgentError(400, `There’s no folder at ${folder}.`);
    const at = this.now();
    const chat: Session = {
      id: randomUUID(),
      kind: 'chat',
      claudeId: randomUUID(),
      title: input.title,
      repoId: '',
      branch: '',
      worktree: folder,
      // A chat's other folders (its item's, when it runs where the code is), given to Claude with --add-dir.
      dirs: input.addDirs ?? [],
      itemId: input.itemId,
      inPlace: false,
      parked: false,
      ticket: null,
      prompt: input.prompt,
      status: 'ready',
      note: null,
      startedAt: null,
      createdAt: at,
      updatedAt: at,
      terminal: false,
      activity: null,
      activityNote: null,
      activityAt: null,
      pr: input.pr ?? null,
      day: input.day ?? null,
    };
    this.write(chat);
    return this.startTerminal(chat.id);
  }

  /**
   * Moves a chat that isn't running to another folder (its item's folder was renamed or moved), taking
   * its conversation along: Claude Code files a conversation under the folder it ran in, so the
   * transcript (and any folder of its own beside it) moves to the new folder's place in ~/.claude/projects.
   */
  moveChat(id: string, folder: string): Session {
    const s = this.get(id);
    if (s.kind !== 'chat' || s.worktree === folder) return s;
    if (this.deps.terms.has(id)) throw new AgentError(409, 'Close the chat before moving it.');
    this.moveConversation(s, folder);
    return this.patch(id, { worktree: folder });
  }

  /** A chat's other folders (its item's folder moved, say); taken up the next time it starts. */
  setChatDirs(id: string, dirs: string[]): Session {
    const s = this.get(id);
    return s.kind === 'chat' ? this.patch(id, { dirs }) : s;
  }

  /** Claude Code files a conversation under the folder it ran in: it goes to `folder`'s place, so Resume finds it there. */
  private moveConversation(s: Session, folder: string): void {
    const root = this.deps.claudeProjects ?? path.join(os.homedir(), '.claude', 'projects');
    const file = `${s.claudeId}.jsonl`;
    const to = path.join(root, claudeProjectDir(folder));
    // Where it is now: where it ran, else wherever Claude Code has it.
    let from: string | null = path.join(root, claudeProjectDir(s.worktree));
    if (!existsSync(path.join(from, file))) {
      from = null;
      try {
        for (const d of readdirSync(root)) if (existsSync(path.join(root, d, file))) from = path.join(root, d);
      } catch {
        // No conversations at all yet.
      }
    }
    if (from && from !== to && !existsSync(path.join(to, file))) {
      mkdirSync(to, { recursive: true });
      renameSync(path.join(from, file), path.join(to, file));
      const own = path.join(from, s.claudeId);
      if (existsSync(own) && !existsSync(path.join(to, s.claudeId))) renameSync(own, path.join(to, s.claudeId));
    }
  }

  /** A checkout an agent can start (or move) in: no other session works there, and it's a git checkout. */
  private checkoutFree(place: Repo, except?: string): void {
    const there = realPath(place.path);
    const other = this.sessions.find((x) => x.id !== except && x.kind === 'agent' && x.status !== 'failed' && x.inPlace && realPath(x.worktree) === there);
    if (other) throw new AgentError(409, `“${other.title}” already works in ${place.name}. Finish it or move it out first.`);
    // An agent that left it with its Claude still open (that shouldn't happen, but did) would edit beside the next one.
    const stray = this.claudesIn(place).find((x) => x.id !== except);
    if (stray) throw new AgentError(409, `${stray.ticket ?? `“${stray.title}”`}’s Claude still runs in ${place.name}, though it left. Close it first.`);
    if (!existsSync(place.path)) throw new AgentError(400, `There’s no checkout at ${place.path}.`);
  }

  /** An agent whose turn in a checkout that keeps its branch is over (see release): it has no folder now. */
  private turnOver(s: Session): boolean {
    if (s.kind !== 'agent' || s.inPlace || s.parked) return false;
    const repo = this.deps.settings().repos.find((r) => r.id === s.repoId);
    return repo?.agentBranch === 'current' && realPath(repo.path) === realPath(s.worktree);
  }

  /** Agents whose Claude runs in this checkout now, by the folder it started in. */
  private claudesIn(place: Repo): Session[] {
    const there = realPath(place.path);
    return this.deps.terms.live().flatMap(({ id, meta }) => {
      const s = this.sessions.find((x) => x.id === id);
      // Only agents: a chat runs where the code is by design (a project's or thread's chat in its code home).
      if (!s || s.kind !== 'agent') return [];
      // One started before terminals kept their folder: a parked agent's ran where it was parked from.
      const cwd = meta.cwd ?? (s.parked ? this.repo(s.repoId).path : s.worktree);
      return realPath(cwd) === there ? [s] : [];
    });
  }

  /**
   * Moves an agent out of its worktree into one of your checkouts (cube2, say), so it can use the Unity
   * Editor that has it open. Claude must be closed and the worktree clean (commit first): the worktree is
   * taken away (its branch kept), the checkout put on the branch (its own changes stashed), and the
   * conversation moved, so Resume carries on there.
   */
  async moveIn(id: string, repoId: string): Promise<{ session: Session; previous: string; stashed: string | null }> {
    const parked = this.get(id);
    if (parked.parked) return this.moveParkedIn(parked, this.repo(repoId));
    if (this.turnOver(parked)) {
      // Back into the checkout it worked in, on whatever branch that's on: nothing moves.
      if (repoId !== parked.repoId) throw new AgentError(400, `It worked in ${this.repo(parked.repoId).name}: it can only go back there.`);
      this.checkoutFree(this.repo(repoId), id);
      const session = this.patch(id, { inPlace: true });
      return { session, previous: session.branch, stashed: null };
    }
    const s = this.workable(id);
    if (s.inPlace) throw new AgentError(400, 'It already works in a checkout.');
    const place = this.repo(repoId);
    // A web app's checkout stays on its branch: an agent's own branch comes in by merging it, not by moving there.
    if (place.agentBranch === 'current') throw new AgentError(400, `${place.name} stays on its own branch, so an agent with a branch of its own can’t move there. Merge its branch instead.`);
    this.checkoutFree(place, id);
    if (this.deps.terms.has(id)) throw new AgentError(409, 'Close Claude first: it moves while it isn’t running.');
    const host = this.repo(s.repoId);
    const changed = await this.gitCall(this.deps.git.dirty(s.worktree));
    if (changed.length > 0) {
      throw new AgentError(409, `Its worktree has ${changed.length} uncommitted change${changed.length === 1 ? '' : 's'} (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', …' : ''}). Ask it to commit, or drop them, then move it.`);
    }
    const from = s.worktree;
    const sameRepo = realPath(host.path) === realPath(place.path) || (await this.gitCall(this.deps.git.sameRepo(host.path, place.path)));
    // The branch can be out in one worktree of a repo only: the worktree goes first. From another
    // clone, the branch is fetched from the worktree before it goes.
    let r: { previous: string; stashed: string | null };
    if (sameRepo) {
      await this.gitCall(this.deps.git.dropWorktree(host.path, from));
      r = await this.gitCall(this.own(place.path, () => this.deps.git.workIn(place.path, s.branch, {}, () => undefined)));
    } else {
      r = await this.gitCall(this.own(place.path, () => this.deps.git.workIn(place.path, s.branch, { source: from }, () => undefined)));
      await this.gitCall(this.deps.git.dropWorktree(host.path, from));
    }
    this.moveConversation(s, place.path);
    const session = this.patch(id, { worktree: place.path, repoId: place.id, inPlace: true, dirs: [] });
    return { session, ...r };
  }

  /** A parked agent back into a checkout: its branch is there already, or fetched from its repo's. */
  private async moveParkedIn(s: Session, place: Repo): Promise<{ session: Session; previous: string; stashed: string | null }> {
    if (s.kind !== 'agent' || s.status !== 'ready') throw new AgentError(400, 'It can’t move now.');
    this.checkoutFree(place, s.id);
    const host = this.repo(s.repoId);
    const sameRepo = realPath(host.path) === realPath(place.path) || (await this.gitCall(this.deps.git.sameRepo(host.path, place.path)));
    const r = await this.gitCall(this.own(place.path, () => this.deps.git.workIn(place.path, s.branch, sameRepo ? {} : { source: host.path }, () => undefined)));
    this.moveConversation(s, place.path);
    const session = this.patch(s.id, { worktree: place.path, repoId: place.id, inPlace: true, parked: false, dirs: [] });
    return { session, ...r };
  }

  /**
   * Frees the checkout the agent works in, touching nothing there: the agent keeps its branch, commits,
   * PR and conversation, with no folder until it's resumed (then a worktree is made for it) or moved into
   * a checkout again. Refused while there are uncommitted changes in the checkout, and while Claude runs
   * unless `closeClaude` (its conversation is saved).
   */
  async park(id: string, o: { closeClaude?: boolean } = {}): Promise<Session> {
    const s = this.workable(id);
    if (!s.inPlace) throw new AgentError(400, 'It doesn’t work in a checkout.');
    const changed = await this.uncommitted(id);
    if (changed.length > 0) {
      throw new AgentError(409, `${s.ticket ?? s.title}’s agent has ${changed.length} uncommitted change${changed.length === 1 ? '' : 's'} in ${this.repo(s.repoId).name} (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', …' : ''}). Ask it to commit, or drop them, first.`);
    }
    if (this.deps.terms.has(id)) {
      if (!o.closeClaude) throw new AgentError(409, 'Close Claude first.');
      await this.hangUp(id);
    }
    return this.release(s);
  }

  /**
   * The uncommitted files that may be the agent's work: all of a worktree's; in a checkout, code, data, or
   * files its branch changed (Unity's own churn there is the checkout's, stashed when the next agent starts).
   */
  async uncommitted(id: string): Promise<string[]> {
    const s = this.workable(id);
    const dirty = await this.gitCall(this.deps.git.dirty(s.worktree));
    if (!s.inPlace) return dirty;
    const repo = this.repo(s.repoId);
    const touched = new Set((await this.deps.git.git(s.worktree, ['diff', '--name-only', `origin/${repo.base}...HEAD`]).catch(() => '')).split('\n').filter(Boolean));
    return dirty.filter((f) => lingerKind(f, { touched: touched.has(f), unityProject: repo.unityProject }).kind === 'work');
  }

  /** Its checkout freed (see park), with no checks: for an agent that's done. */
  private release(s: Session): Session {
    const repo = this.repo(s.repoId);
    // Agents there stay on the checkout's branch: nothing to park it on. Its turn there is over; Move to
    // <checkout> brings it back.
    if (repo.agentBranch === 'current') return this.patch(s.id, { inPlace: false });
    return this.patch(s.id, { inPlace: false, parked: true, worktree: worktreePath(repo, s.branch), dirs: repo.sparse ? repo.defaultDirs : [] });
  }

  /**
   * Frees each checkout whose agent is done (`done` says why, or null), once its Claude is closed: its
   * PR merged or closed, or its ticket in QA. Nothing in the checkout changes; the next agent started
   * there switches it to its own branch. Answers the ones freed.
   */
  releaseDone(done: (s: Session) => string | null): Session[] {
    const freed: Session[] = [];
    for (const s of this.sessions.filter((x) => x.kind === 'agent' && x.inPlace && x.status === 'ready' && !this.deps.terms.has(x.id))) {
      const why = done(s);
      if (why) freed.push(this.patch(this.release(s).id, { activityNote: `Left ${this.repo(s.repoId).name}: ${why}.` }));
    }
    return freed;
  }

  /**
   * You switched its checkout off its branch by hand: its Claude closed if it's running (conversation
   * saved), then the checkout freed as for a done agent, with `note` on it. Nothing in the checkout changes.
   */
  async leave(id: string, note: string): Promise<Session> {
    const s = this.get(id);
    if (s.kind !== 'agent' || !s.inPlace) return s;
    if (this.deps.terms.has(id)) await this.hangUp(id);
    return this.patch(this.release(this.get(id)).id, { activityNote: note });
  }

  /** Whether the session's Claude is running now. */
  running(id: string): boolean {
    return this.deps.terms.has(id);
  }

  /** The agents with a worktree of the checkout now. */
  worktreesOf(repoId: string): Session[] {
    const checkout = this.deps.settings().repos.find((r) => r.id === repoId)?.path;
    return this.sessions.filter((s) => holdsWorktree(s, repoId, checkout));
  }

  /** Refuses when the checkout's factory has made as many worktrees as it may. */
  private worktreeRoom(repo: Repo): void {
    const held = this.worktreesOf(repo.id);
    if (repo.worktreeLimit > 0 && held.length >= repo.worktreeLimit) {
      throw new AgentError(409, `${repo.factoryName || `${repo.name}’s worktrees`} already has ${held.length} (its limit). Clean out the done ones (Clean up, on the Agents tab), or raise the limit in the project’s environments.`);
    }
  }

  /** Gives a parked agent its worktree (in the background, as one is made at the start), then starts Claude. */
  private unpark(id: string): Session {
    const s = this.get(id);
    const repo = this.repo(s.repoId);
    this.worktreeRoom(repo);
    const session = this.patch(id, { status: 'creating', note: 'Making its worktree' });
    const step = (note: string) => void this.patch(id, { note });
    const job = (async () => {
      // The checkout it left may still have its branch out: let go of it (no files change there).
      await this.own(repo.path, () => this.deps.git.release(repo.path, s.branch));
      await this.deps.git.addWorktree(repo, s.branch, s.worktree, s.dirs, step, { existing: true });
    })()
      .then(
        () => {
          this.moveConversation(s, s.worktree);
          this.patch(id, { status: 'ready', note: null, parked: false });
          try {
            this.startTerminal(id);
          } catch (err) {
            this.patch(id, { activityNote: `Couldn’t start Claude: ${(err as Error).message}` });
          }
        },
        (err: Error) => void this.patch(id, { status: 'ready', note: null, activityNote: `Its worktree couldn’t be made: ${err.message}` }),
      )
      .finally(() => this.creating.delete(job));
    this.creating.add(job);
    return session;
  }

  /**
   * Closes Claude and waits for it to end: hung up as closing its window would, then, if it's still
   * there after a few seconds (Claude doesn't always end on a hang-up), told to quit.
   */
  private async hangUp(id: string): Promise<void> {
    const gone = async (ms: number) => {
      for (let i = 0; i < ms / 100 && this.deps.terms.has(id); i++) await new Promise((r) => setTimeout(r, 100));
      return !this.deps.terms.has(id);
    };
    this.deps.terms.hangup(id);
    if (await gone(this.hangupMs)) return;
    this.deps.terms.hangup(id, 'SIGTERM');
    await gone(this.hangupMs);
    if (this.deps.terms.has(id)) throw new AgentError(409, 'Claude didn’t close. Close it in the terminal, then try again.');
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
    // Parked: its worktree is made first, then Claude starts on its own.
    if (s.parked && s.status === 'ready') return this.unpark(id);
    if (this.turnOver(s)) throw new AgentError(400, `Its turn in ${this.repo(s.repoId).name} is over. Move it to ${this.repo(s.repoId).name} to carry on there.`);
    if (s.status !== 'ready') throw new AgentError(400, s.status === 'creating' ? 'Its worktree isn’t ready yet.' : 'This session failed to start. Remove it and try again.');
    if (!existsSync(s.worktree)) throw new AgentError(400, s.kind === 'chat' ? `Its folder is gone: ${s.worktree}` : `Its worktree is gone: ${s.worktree}`);
    const token = randomBytes(24).toString('hex');
    this.tokens.set(id, token);
    const a = this.deps.settings();
    const script = writeLauncher({ dataDir: this.deps.dataDir, session: s, mode: s.kind === 'chat' ? a.chatPermissionMode : a.permissionMode, port: this.deps.port, token, claudeBin: this.deps.claudeBin, system: this.deps.standing?.(s) ?? null });
    this.deps.terms.spawn(id, { file: '/bin/zsh', args: [script], cwd: s.worktree, env: { ...cleanEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', WORKBENCH_SESSION: id }, cols: size?.cols, rows: size?.rows }, { token, cwd: s.worktree });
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
    void this.hangUp(id).catch(() => undefined);
  }

  /** The session whose running Claude holds this token (given to its hooks and connector); else refused. */
  authorize(id: string, token: string): Session {
    const want = this.tokens.get(id);
    if (!want || token.length !== want.length || !timingSafeEqual(Buffer.from(token), Buffer.from(want))) throw new AgentError(403, 'Bad session token.');
    return this.get(id);
  }

  /** A hook from the session's Claude Code. Unknown sessions and wrong tokens are refused. */
  hook(id: string, event: string, token: string, body: unknown): void {
    this.authorize(id, token);
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) throw new AgentError(404, 'Unknown hook.');
    const b = (body ?? {}) as { message?: unknown; notification_type?: unknown };
    const message = typeof b.message === 'string' ? b.message.slice(0, 300) : null;
    const set = (activity: Activity | null, note: string | null) => {
      const s = this.get(id);
      if (s.activity !== activity || s.activityNote !== note) this.patch(id, { activity, activityNote: note, activityAt: this.now() });
    };
    switch (event as HookEvent) {
      case 'PostToolUse':
        this.deps.toolUsed?.(this.get(id), (body ?? {}) as { tool_name?: unknown; tool_input?: unknown; tool_response?: unknown });
        return set('working', null);
      case 'UserPromptSubmit':
        return set('working', null);
      case 'Notification': {
        // Claude Code notifies for an approval it needs, and when it has waited a while for your input.
        const idle = b.notification_type === 'idle_prompt' || (message !== null && /waiting for your input/i.test(message));
        return idle ? set('idle', null) : set('needs-you', message ?? 'Claude needs you');
      }
      case 'Stop':
        set('idle', null);
        return this.deps.turnEnded?.(this.get(id));
      case 'SessionEnd':
        set(null, null);
        return this.deps.turnEnded?.(this.get(id));
    }
  }

  attach(id: string, listener: Listener) {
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

  /** A session's terminal ended (also one that ended while Workbench was stopped). */
  ended(id: string, code: number): void {
    this.tokens.delete(id);
    // While Workbench stops, the database may already be closed.
    if (!this.stopping && this.sessions.some((x) => x.id === id)) {
      this.patch(id, { terminal: false, activity: null, activityNote: code === 0 || code === 129 ? 'Claude exited. Resume to carry on.' : `Claude exited (code ${code}). Resume to carry on.`, activityAt: this.now() });
    }
  }

  /**
   * After a restart: takes back the terminals still running in the terminal host (their sessions are
   * running again, with the token their hooks hold), and hears which ended while Workbench was away.
   * One whose session is gone is hung up.
   */
  adopt(): void {
    for (const { id, meta } of this.deps.terms.live()) {
      // The host also runs environments' servers; those aren't sessions.
      if (id.startsWith('server:')) continue;
      if (!this.sessions.some((x) => x.id === id)) {
        this.deps.terms.hangup(id);
        continue;
      }
      this.tokens.set(id, meta.token);
      const s = this.get(id);
      const left = s.parked && !s.inPlace ? this.repo(s.repoId) : null;
      const note = left ? `Its Claude still runs in ${left.name}, which it left. Close it, then Resume to carry on in a worktree.` : null;
      if (!s.terminal || note) this.patch(id, { terminal: true, activityNote: note, activityAt: this.now() });
    }
  }

  /** Workbench is stopping: in-process terminals end; the terminal host's keep running. */
  async shutdown(): Promise<void> {
    this.stopping = true;
    await this.deps.terms.shutdown();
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
    // A chat's folder isn't Workbench's, nor a checkout an agent worked in: only the session goes.
    const checkout = s.inPlace || this.deps.settings().repos.some((r) => realPath(r.path) === realPath(s.worktree));
    if (s.kind === 'agent' && !checkout && opts.worktree && s.status === 'ready' && existsSync(s.worktree)) {
      try {
        const r = await this.deps.git.removeWorktree(this.repo(s.repoId), s.worktree, opts.branch, s.pr?.state === 'MERGED');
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

  /** A ready session whose worktree is still there. */
  private workable(id: string): Session {
    const s = this.get(id);
    if (s.kind === 'chat') throw new AgentError(400, 'A chat has no branch.');
    if (s.status !== 'ready') throw new AgentError(400, s.status === 'creating' ? 'Its worktree isn’t ready yet.' : 'This session failed to start.');
    if (s.parked) throw new AgentError(400, 'It’s parked, with no folder of its own: Resume it (a worktree is made for it) or move it to a checkout first.');
    if (!existsSync(s.worktree)) throw new AgentError(400, `Its worktree is gone: ${s.worktree}`);
    return s;
  }

  private async gitCall<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (err) {
      if (err instanceof GitError || err instanceof GitHubError) throw new AgentError(err.status, err.message);
      throw err;
    }
  }

  /** What the session's branch holds against its base, without the suggested pull request. */
  async changes(id: string): Promise<Omit<BranchChanges, 'draft'>> {
    const s = this.workable(id);
    return this.gitCall(this.deps.git.changes(this.repo(s.repoId), s.worktree, s.branch));
  }

  /** One changed file's diff. Only a file the branch changed: anything else is refused. */
  async diff(id: string, file: string): Promise<{ text: string; cut: boolean }> {
    const s = this.workable(id);
    const changes = await this.changes(id);
    if (!changes.files.some((f) => f.path === file)) throw new AgentError(404, 'That file isn’t changed on this branch.');
    return this.gitCall(this.deps.git.diff(this.repo(s.repoId), s.worktree, file));
  }

  /** Pushes the session's branch to origin. */
  async push(id: string): Promise<void> {
    const s = this.workable(id);
    await this.gitCall(this.deps.git.push(s.worktree, s.branch));
  }

  /** Looks its pull request up on GitHub (one Claude opened is found too). */
  async refreshPr(id: string): Promise<Session> {
    const s = this.get(id);
    // A parked agent has no folder: GitHub is asked from its repo's checkout.
    const where = s.parked ? this.repo(s.repoId).path : this.workable(id).worktree;
    const pr = await this.gitCall(this.deps.github.find(where, s.branch, this.now()));
    // A closed-and-gone lookup keeps the last one seen, so a merged PR stays merged.
    if (!pr && s.pr) return s;
    return this.patch(id, { pr });
  }

  /** Pushes the branch and opens a pull request into the base. */
  async openPr(id: string, o: { title: string; body: string; draft: boolean }): Promise<Session> {
    const s = this.workable(id);
    if (s.pr?.state === 'OPEN') throw new AgentError(409, `It already has pull request #${s.pr.number}.`);
    const title = o.title.trim().replace(/\s+/g, ' ').slice(0, 250);
    if (!title) throw new AgentError(400, 'A pull request needs a title.');
    const repo = this.repo(s.repoId);
    const changes = await this.changes(id);
    if (changes.ahead === 0) throw new AgentError(400, `The branch has no commits that aren’t on origin/${repo.base}. Ask Claude to commit first.`);
    await this.push(id);
    const pr = await this.gitCall(this.deps.github.create(s.worktree, { base: repo.base, head: s.branch, title, body: o.body.slice(0, 60_000), draft: o.draft }, this.now()));
    return this.patch(id, { pr });
  }

  /** Asks the session's Claude, in its terminal, to push and open the pull request itself. */
  askForPr(id: string): void {
    const s = this.get(id);
    if (!this.deps.terms.has(id)) throw new AgentError(400, 'Claude isn’t running. Resume it first.');
    this.say(id, prRequest(s, this.repo(s.repoId).base));
  }

  /** Types a message into Claude's prompt and sends it. Enter goes separately, or it lands as a pasted newline. */
  private say(id: string, text: string): void {
    this.deps.terms.write(id, text);
    setTimeout(() => {
      if (this.deps.terms.has(id)) this.deps.terms.write(id, '\r');
    }, 150);
  }

  /** Checks every open pull request (a timer calls this). Errors are left for the next go. */
  async refreshOpenPrs(): Promise<void> {
    for (const s of this.sessions.filter((x) => x.kind === 'agent' && x.pr?.state === 'OPEN' && x.status === 'ready' && (x.parked || existsSync(x.worktree)))) {
      try {
        await this.refreshPr(s.id);
      } catch {
        // gh offline or signed out: try again later.
      }
    }
  }

  /**
   * Done with a session: closes Claude if it's running, then removes the session, its worktree and its
   * branch (the branch only if merged; else it's kept and named).
   */
  async finish(id: string): Promise<{ note: string | null }> {
    if (this.get(id).kind === 'chat') throw new AgentError(400, 'A chat has nothing to finish. Remove it instead.');
    if (this.deps.terms.has(id)) await this.hangUp(id);
    return this.remove(id, { worktree: true, branch: true });
  }

  /** Every worktree of every repo, marked with the session working in it. */
  async worktrees(): Promise<{ repoId: string; error: string | null; worktrees: WorktreeInfo[] }[]> {
    const byPath = new Map(this.sessions.filter((s) => s.kind === 'agent').map((s) => [realPath(s.worktree), s.id]));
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
    if (this.sessions.some((s) => s.kind === 'agent' && realPath(s.worktree) === realPath(dest))) throw new AgentError(400, 'A session works there. Remove the session instead.');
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
    green: [
      ...sessions.filter((s) => s.activity === 'idle').map((s) => ({ key: `idle:${s.id}@${s.activityAt}`, text: `${s.title}: Claude finished its turn` })),
      ...sessions.filter((s) => s.pr?.state === 'MERGED').map((s) => ({ key: `merged:${s.id}`, text: `${s.title}: pull request merged. Finish it to clean up.` })),
    ],
    red: needs ? `${needs.title}: ${needs.activityNote ?? 'needs you'}` : failed ? `${failed.title}: ${failed.note ?? 'failed'}` : null,
  };
}
