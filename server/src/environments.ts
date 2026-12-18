// Environments: checkouts with a server solution or a Unity project (a project's environments), as places to run
// things. The server runs from Rider's run configurations in the repo, in the terminal host (so it keeps
// going while Workbench restarts), and can be stopped whoever started it, Rider included.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { envKind, type Repo } from '../../shared/agents.ts';
import { nextSwitch, serverOnSwitch, staleCode, worthAsking, type BranchSwitch, type SwitchAgent } from '../../shared/branchSwitch.ts';
import { lingerKind, type DiscardedPatch, type LingeringFile } from '../../shared/lingering.ts';
import { elapsedSeconds, parseEnvFile, parseRunConfig, testCommand, type EnvironmentInfo, type RunConfig, type ServerProcess, type ServerRun, type TestRun } from '../../shared/environments.ts';
import type { Db } from './db.ts';
import { cleanEnv, run as runCmd, type Runner } from './exec.ts';
import { realPath, type Git } from './git.ts';
import type { Listener, Terminals } from './term.ts';
import { runningEditor } from './unity.ts';

export class EnvError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TERM_PREFIX = 'server:';
/** A test run's terminal: `tests:<run id>`. */
const TEST_PREFIX = 'tests:';
/** A worktree an agent works in, as an environment: `wt-<session id>`. */
const WT_PREFIX = 'wt-';
const KEEP_RUNS = 20;

interface Deps {
  db: Db;
  /** Workbench's data folder: changes thrown away are saved under discarded/ first. */
  dataDir: string;
  git: Git;
  terms: Terminals;
  repos: () => readonly Repo[];
  /** The worktrees agents work in (their session, a name, its folder, and the checkout it's of). */
  worktrees?: () => readonly { id: string; name: string; path: string; repoId: string }[];
  run?: Runner;
  now?: () => string;
  /** Stopping a server: how long it gets to exit before it's killed. */
  graceMs?: number;
  /** How long a checkout's files must be quiet before its server restarts for them. */
  settleMs?: number;
  /** How long a checkout's HEAD must be still before a switch counts (a rebase, or a checkout and back, doesn't). */
  headSettleMs?: number;
}

/** Folders whose changes never restart a server: git's, builds', editors', and the Unity client's (passed in). */
const QUIET_DIRS = new Set(['.git', 'bin', 'obj', '.idea', '.vs', '.vscode', 'node_modules', 'Library', 'Temp', 'Logs']);
function ignored(file: string, unityProject: string): boolean {
  const parts = file.split(/[\\/]/);
  if (parts.some((p) => QUIET_DIRS.has(p))) return true;
  if (unityProject && (file === unityProject || file.startsWith(`${unityProject}/`))) return true;
  const leaf = parts[parts.length - 1] ?? '';
  return leaf === '.DS_Store' || leaf.endsWith('~') || leaf.endsWith('.swp') || leaf.endsWith('.log');
}

type RunRow = { id: string; env_id: string; config: string; started_at: string; ended_at: string | null; exit_code: number | null };

/** Whether a web app answers at its address (any answer short of a server error), within a moment. */
async function answers(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' });
    return r.status < 500;
  } catch {
    return false;
  }
}

export class EnvironmentService {
  private readonly deps: Deps;
  private readonly sh: Runner;
  private readonly now: () => string;
  /** Git's answers per checkout for a few seconds: the tab asks often, and a big repo's status is slow. */
  private readonly gitCache = new Map<string, { at: number; branch: string | null; detached: boolean; heads: string[]; changes: number | null; sparse: string[] | null }>();

  // Restarting by itself (see EnvironmentInfo.autoRestart).
  private readonly auto = new Map<string, { at: string; why: string; error: string | null }>();
  private readonly pending = new Map<string, { timer: NodeJS.Timeout | null; whys: Set<string>; force: boolean }>();
  private readonly restarting = new Set<string>();
  /** What each server was started on (see fingerprint), to tell real changes from noise. */
  private readonly startedOn = new Map<string, string>();
  private readonly watchers = new Map<string, FSWatcher>();
  /** Each environment's last test run, while Workbench runs. */
  private readonly testRuns = new Map<string, TestRun>();
  /** Set by the app: an agent working in the checkout is mid-turn, so a restart waits for its turn to end. */
  busy: (envId: string) => boolean = () => false;

  // A branch switched by hand (see shared/branchSwitch.ts).
  /** The branch (or detached commit) each checkout was last seen on. */
  private readonly heads = new Map<string, string>();
  /** Checkouts Workbench is switching itself just now (see ownSwitch): their HEAD moving isn't you. */
  private readonly holds = new Map<string, number>();
  private readonly headTimers = new Map<string, NodeJS.Timeout>();
  private readonly headWatchers = new Map<string, FSWatcher>();
  private readonly checking = new Set<string>();
  private closed = false;
  /** Each checkout's prompt about a switch, until it's answered, dismissed or switched back. */
  private readonly switches = new Map<string, BranchSwitch>();
  /** The server running from each checkout (its pid; `pending` while a run here builds) and the branch it was started on. */
  private readonly serverCode = new Map<string, { key: string; branch: string }>();
  /** Set by the app: deals with the agent holding the checkout, and finds a parked one to move back in. */
  onSwitch: (env: Repo, from: string, to: string, prev: BranchSwitch | null) => Promise<Pick<BranchSwitch, 'agent' | 'moveBack'>> = async () => ({ agent: null, moveBack: null });
  /** Set by the app: a switch's prompt is up (the desktop notification). */
  switchNoticed: (env: Repo, sw: BranchSwitch) => void = () => undefined;

  constructor(deps: Deps) {
    this.deps = deps;
    this.sh = deps.run ?? runCmd;
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  static isTerm(id: string): boolean {
    return id.startsWith(TERM_PREFIX) || id.startsWith(TEST_PREFIX);
  }

  /** The checkouts, then each worktree an agent works in (made by a checkout's factory), as one of its own. */
  private envs(): Repo[] {
    const repos = this.deps.repos();
    const trees = (this.deps.worktrees?.() ?? []).flatMap((w) => {
      const repo = repos.find((r) => r.id === w.repoId);
      if (!repo || !existsSync(w.path)) return [];
      return [{ ...repo, id: `${WT_PREFIX}${w.id}`, name: w.name, path: w.path, hostsWorktrees: false, factoryName: '', worktreeLimit: 0, appUrl: '' }];
    });
    return [...repos, ...trees];
  }

  private worktreeOf(env: Repo): { of: string; sessionId: string } | null {
    if (!env.id.startsWith(WT_PREFIX)) return null;
    const sessionId = env.id.slice(WT_PREFIX.length);
    const of = this.deps.repos().find((r) => (this.deps.worktrees?.() ?? []).some((w) => w.id === sessionId && w.repoId === r.id));
    return { of: of?.name ?? '', sessionId };
  }

  private env(id: string): Repo {
    const e = this.envs().find((r) => r.id === id);
    if (!e) throw new EnvError(404, 'No such environment. Add it in its project’s environments.');
    return e;
  }

  /** Rider's run configurations for the server: `.run/*.run.xml` beside its solution. */
  configs(env: Repo): RunConfig[] {
    if (!env.serverProject) return [];
    const projectDir = path.join(env.path, path.dirname(env.serverProject));
    const dir = path.join(projectDir, '.run');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.run.xml'))
      .sort()
      .flatMap((f) => {
        try {
          const c = parseRunConfig(readFileSync(path.join(dir, f), 'utf8'), projectDir);
          return c ? [c] : [];
        } catch {
          return [];
        }
      })
      // By name, so the plain one (CubeService.Local) comes before its variants and is the default.
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Server processes running from any environment: a configuration's program, by path. */
  async servers(): Promise<{ envId: string; proc: ServerProcess }[]> {
    const programs = this.envs().flatMap((e) => this.configs(e).map((c) => ({ envId: e.id, exe: c.exe })));
    if (programs.length === 0) return [];
    const ps = await this.sh('ps', ['-axo', 'pid=,ppid=,etime=,command='], { timeoutMs: 5000 });
    if (ps.code !== 0) return [];
    const rows = ps.stdout
      .split('\n')
      .map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), etime: m[3]!, command: m[4]! }));
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const ours = new Set(this.liveRunEnvs());
    const out: { envId: string; proc: ServerProcess }[] = [];
    for (const r of rows) {
      const hit = programs.find((p) => r.command === p.exe || r.command.startsWith(`${p.exe} `));
      if (!hit || out.some((o) => o.envId === hit.envId)) continue;
      const parent = byPid.get(r.ppid)?.command ?? '';
      const by: ServerProcess['by'] = /Rider\.app/i.test(parent) ? 'rider' : ours.has(hit.envId) ? 'workbench' : 'other';
      const secs = elapsedSeconds(r.etime) ?? 0;
      out.push({ envId: hit.envId, proc: { pid: r.pid, by, since: new Date(Date.now() - secs * 1000).toISOString(), exe: hit.exe } });
    }
    return out;
  }

  private async gitState(env: Repo) {
    const hit = this.gitCache.get(env.id);
    if (hit && Date.now() - hit.at < 5000) return hit;
    const g = this.deps.git;
    const [branch, sha, status, heads, sparse] = await Promise.all([
      g.git(env.path, ['branch', '--show-current']).then((s) => s.trim(), () => null),
      g.git(env.path, ['rev-parse', '--short', 'HEAD']).then((s) => s.trim(), () => null),
      g.git(env.path, ['status', '--porcelain', '--untracked-files=no'], 60_000).then((s) => s.split('\n').filter(Boolean).length, () => null),
      g.git(env.path, ['branch', '--points-at', 'HEAD', '--format=%(refname:short)']).then((s) => s.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('(')), () => []),
      g.git(env.path, ['config', '--get', '--bool', 'core.sparseCheckout']).then(
        (on) => (on.trim() === 'true' ? g.git(env.path, ['sparse-checkout', 'list']).then((s) => s.split('\n').map((l) => l.trim()).filter(Boolean), () => null) : null),
        () => null,
      ),
    ]);
    const detached = !branch && !!sha;
    const state = { at: Date.now(), branch: branch || sha, detached, heads: detached ? heads : [], changes: status, sparse };
    this.gitCache.set(env.id, state);
    return state;
  }

  private runs(envId: string): ServerRun[] {
    return this.deps.db
      .all<RunRow>('SELECT * FROM server_runs WHERE env_id = ? ORDER BY started_at DESC LIMIT 10', envId)
      .map((r) => ({ id: r.id, envId: r.env_id, config: r.config, startedAt: r.started_at, endedAt: r.ended_at, exitCode: r.exit_code, live: this.deps.terms.has(TERM_PREFIX + r.id) }));
  }

  private liveRunEnvs(): string[] {
    return this.deps.db.all<RunRow>('SELECT * FROM server_runs WHERE ended_at IS NULL').flatMap((r) => (this.deps.terms.has(TERM_PREFIX + r.id) ? [r.env_id] : []));
  }

  async list(): Promise<EnvironmentInfo[]> {
    this.watchAll();
    const servers = await this.servers();
    const live = new Set(this.liveRunEnvs());
    return Promise.all(
      this.envs().map(async (e): Promise<EnvironmentInfo> => {
        const g = await this.gitState(e);
        const proc = servers.find((s) => s.envId === e.id)?.proc ?? null;
        // A server seen for the first time was started on what's there, unless that's just changing.
        if (proc && g.branch && !this.headTimers.has(e.id) && !this.holds.has(e.id) && !this.checking.has(e.id)) this.noteServer(e.id, proc, g.branch);
        else if (!proc && !live.has(e.id)) this.serverCode.delete(e.id);
        const worktree = this.worktreeOf(e);
        // A worktree is never opened in Unity.
        const unityDir = e.unityProject && !worktree ? path.join(e.path, e.unityProject) : null;
        const command = testCommand(e);
        return {
          id: e.id,
          name: e.name,
          path: e.path,
          branch: g.branch,
          detached: g.detached,
          heads: g.heads,
          changes: g.changes,
          sparse: g.sparse,
          kind: envKind(e),
          unity: unityDir ? { project: e.unityProject, open: (await runningEditor(unityDir)) !== null } : null,
          app: e.appUrl ? { url: e.appUrl, up: await answers(e.appUrl) } : null,
          solution: e.serverProject || null,
          configs: this.configs(e).map((c) => c.name),
          server: proc,
          runs: this.runs(e.id),
          autoRestart: this.auto.get(e.id) ?? null,
          staleServer: proc ? staleCode(this.serverCode.get(e.id)?.branch ?? null, g.branch) : null,
          switched: this.switches.get(e.id) ?? null,
          worktree,
          tests: command ? { command, run: this.testRun(e.id) } : null,
        };
      }),
    );
  }

  /**
   * Builds and runs the server with one of Rider's configurations, in a terminal. Refused while any
   * environment's server is running (they share ports) or this one's is still starting.
   */
  async start(envId: string, configName: string): Promise<ServerRun> {
    const env = this.env(envId);
    const config = this.configs(env).find((c) => c.name === configName);
    if (!config) throw new EnvError(400, `No run configuration called “${configName}” in ${env.name}.`);
    if (this.liveRunEnvs().includes(env.id)) throw new EnvError(409, `${env.name}'s server is already starting or running.`);
    const running = (await this.servers())[0];
    if (running) {
      const where = this.envs().find((e) => e.id === running.envId)?.name ?? running.envId;
      throw new EnvError(409, `${where}'s server is running (${running.proc.by === 'rider' ? 'started in Rider' : running.proc.by === 'workbench' ? 'started here' : `pid ${running.proc.pid}`}). Stop it first: they share ports.`);
    }
    const vars: Record<string, string> = config.passParentEnvs ? cleanEnv() : { PATH: process.env.PATH ?? '/usr/bin:/bin' };
    for (const f of config.envFiles) {
      if (!existsSync(f)) {
        const shop = f.endsWith(path.join('ShopServices', '.env.local'));
        throw new EnvError(400, shop ? `${configName} needs the shop stack: run Backend/ShopServices/Scripts/run-local.sh first (it writes ${f}).` : `${configName} needs ${f}, which isn't there.`);
      }
      Object.assign(vars, parseEnvFile(readFileSync(f, 'utf8')));
    }
    Object.assign(vars, config.envs, { TERM: 'xterm-256color' });
    this.watchAll();
    this.startedOn.set(env.id, await this.fingerprint(env));
    this.serverCode.set(env.id, { key: 'pending', branch: (await this.head(env)) ?? '' });
    const id = randomUUID();
    const startedAt = this.now();
    this.deps.db.run('INSERT INTO server_runs (id, env_id, config, started_at) VALUES (?, ?, ?, ?)', id, env.id, config.name, startedAt);
    this.deps.db.run(
      'DELETE FROM server_runs WHERE env_id = ? AND id NOT IN (SELECT id FROM server_runs WHERE env_id = ? ORDER BY started_at DESC LIMIT ?)',
      env.id,
      env.id,
      KEEP_RUNS,
    );
    // Build as Rider does before running, then run the program itself (no dotnet run wrapper).
    const script = 'set -e; printf "\\033[2m▶ dotnet build %s\\033[0m\\n" "$1"; dotnet build "$1" -c Debug -nologo; cd "$2"; printf "\\033[2m▶ %s\\033[0m\\n" "$3"; exec "$3" ${=4}';
    this.deps.terms.spawn(TERM_PREFIX + id, { file: '/bin/zsh', args: ['-c', script, 'server', config.project, config.workDir, config.exe, config.args], cwd: env.path, env: vars, cols: 160, rows: 40 }, { token: '' });
    return this.runs(env.id).find((r) => r.id === id)!;
  }

  /**
   * Stops the environment's server, whoever started it: one Workbench runs gets Ctrl+C (and a hang-up if
   * it's still building); one from Rider or elsewhere gets SIGTERM. Anything left after the grace period
   * is killed.
   */
  async stop(envId: string): Promise<void> {
    const env = this.env(envId);
    const grace = this.deps.graceMs ?? 8000;
    const live = this.deps.db.all<RunRow>('SELECT * FROM server_runs WHERE env_id = ? AND ended_at IS NULL', env.id).filter((r) => this.deps.terms.has(TERM_PREFIX + r.id));
    const proc = (await this.servers()).find((s) => s.envId === env.id)?.proc ?? null;
    if (!proc && live.length === 0) throw new EnvError(400, `${env.name}'s server isn't running.`);
    for (const r of live) this.deps.terms.write(TERM_PREFIX + r.id, '\x03');
    if (proc && live.length === 0) {
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    }
    const gone = async () => !(await this.servers()).some((s) => s.envId === env.id) && live.every((r) => !this.deps.terms.has(TERM_PREFIX + r.id));
    const deadline = Date.now() + grace;
    while (!(await gone()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    if (await gone()) return;
    for (const r of live) this.deps.terms.hangup(TERM_PREFIX + r.id);
    const still = (await this.servers()).find((s) => s.envId === env.id)?.proc;
    if (still) {
      try {
        process.kill(still.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }

  /**
   * Restarts the environment's server soon, if Workbench runs it: `force` (an agent took the checkout)
   * whatever changed, else only if its code or content differs from what it was started on. Calls
   * close together become one restart, after the checkout has been quiet for a few seconds and the agent
   * working there has ended its turn.
   */
  schedule(envId: string, why: string, o: { force?: boolean } = {}): void {
    const p = this.pending.get(envId) ?? { timer: null, whys: new Set<string>(), force: false };
    if (p.timer) clearTimeout(p.timer);
    p.whys.add(why);
    p.force = p.force || o.force === true;
    p.timer = setTimeout(() => void this.fire(envId), this.deps.settleMs ?? 5000);
    p.timer.unref();
    this.pending.set(envId, p);
  }

  private async fire(envId: string): Promise<void> {
    const p = this.pending.get(envId);
    if (!p || this.closed) return;
    if (this.restarting.has(envId) || this.busy(envId)) {
      p.timer = setTimeout(() => void this.fire(envId), this.deps.settleMs ?? 5000);
      p.timer.unref();
      return;
    }
    this.pending.delete(envId);
    this.restarting.add(envId);
    try {
      await this.restartFor(envId, [...p.whys], p.force);
    } catch {
      // Workbench stopped meanwhile (its database closed): nothing to restart now.
    } finally {
      this.restarting.delete(envId);
    }
  }

  private async restartFor(envId: string, whys: string[], force: boolean): Promise<void> {
    const env = this.envs().find((e) => e.id === envId);
    if (!env?.serverProject) return;
    const why = whys.join(', ');
    const live = this.deps.db.all<RunRow>('SELECT * FROM server_runs WHERE env_id = ? AND ended_at IS NULL ORDER BY started_at DESC', envId).find((r) => this.deps.terms.has(TERM_PREFIX + r.id));
    if (!live) {
      // Not Workbench's to restart: say so when an agent took the checkout.
      const proc = (await this.servers()).find((s) => s.envId === envId)?.proc;
      if (proc && force) this.auto.set(envId, { at: this.now(), why, error: `it was started ${proc.by === 'rider' ? 'in Rider' : 'outside Workbench'}, so restart it there` });
      return;
    }
    if (!force) {
      // The checkout was switched off the branch it was started on: the switch's prompt asks instead.
      const code = this.serverCode.get(envId)?.branch;
      if (code && code !== (await this.head(env))) return;
      if ((await this.fingerprint(env)) === this.startedOn.get(envId)) return;
    }
    try {
      await this.stop(envId);
      await this.start(envId, live.config);
      this.auto.set(envId, { at: this.now(), why, error: null });
    } catch (err) {
      this.auto.set(envId, { at: this.now(), why, error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * The checkout's code and content as they are: its commit, its uncommitted changes and its new files
   * (with when each was last written), leaving out the Unity client.
   */
  private async fingerprint(env: Repo): Promise<string> {
    const g = this.deps.git;
    const only = ['--', '.', ...(env.unityProject ? [`:(exclude)${env.unityProject}`] : [])];
    const [head, diff, added] = await Promise.all([
      g.git(env.path, ['rev-parse', 'HEAD']).catch(() => ''),
      g.git(env.path, ['diff', 'HEAD', '--binary', ...only], 2 * 60_000).catch(() => ''),
      g.git(env.path, ['ls-files', '--others', '--exclude-standard', ...only], 60_000).catch(() => ''),
    ]);
    const h = createHash('sha1').update(head).update(diff);
    for (const f of added.split('\n').filter(Boolean).slice(0, 2000)) {
      let at = 0;
      try {
        at = statSync(path.join(env.path, f)).mtimeMs;
      } catch {
        // Gone again.
      }
      h.update(`${f}\0${at}\n`);
    }
    return h.digest('hex');
  }

  /**
   * Watches each checkout's HEAD for a switch made by hand, and each one with a server for changes to its
   * code or content (see schedule); not agents' worktrees, which change as they work.
   */
  watchAll(): void {
    for (const env of this.envs()) {
      if (env.id.startsWith(WT_PREFIX) || !existsSync(env.path)) continue;
      if (!this.headWatchers.has(env.id)) this.watchHead(env);
      if (!env.serverProject || this.watchers.has(env.id)) continue;
      try {
        const w = watch(env.path, { recursive: true }, (_event, file) => {
          if (file && !ignored(String(file), env.unityProject)) this.schedule(env.id, 'its code or content changed');
        });
        w.on('error', () => {
          w.close();
          this.watchers.delete(env.id);
        });
        w.unref();
        this.watchers.set(env.id, w);
        // A server already running (from before Workbench restarted): what's there now is what it runs.
        if (!this.startedOn.has(env.id)) void this.fingerprint(env).then((f) => this.startedOn.has(env.id) || this.startedOn.set(env.id, f));
      } catch {
        // Can't watch it (gone, say): changes there don't restart it.
      }
    }
  }

  /** The branch the checkout is on, or its commit (short) when detached; null if git can't say. */
  private async head(env: Repo): Promise<string | null> {
    const g = this.deps.git;
    const branch = await g.git(env.path, ['branch', '--show-current']).then((s) => s.trim(), () => null);
    if (branch !== '') return branch;
    return g.git(env.path, ['rev-parse', '--short', 'HEAD']).then((s) => s.trim() || null, () => null);
  }

  private async commit(env: Repo): Promise<string | null> {
    return this.deps.git.git(env.path, ['rev-parse', 'HEAD']).then((s) => s.trim() || null, () => null);
  }

  /** The checkout's git folder: `.git`, or where a `.git` file points. */
  private gitDir(env: Repo): string | null {
    const dotGit = path.join(env.path, '.git');
    try {
      if (statSync(dotGit).isDirectory()) return dotGit;
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
      return m ? path.resolve(env.path, m[1]!.trim()) : null;
    } catch {
      return null;
    }
  }

  /** Git writes HEAD by renaming HEAD.lock over it, so its folder is watched, not the file. */
  private watchHead(env: Repo): void {
    const dir = this.gitDir(env);
    if (!dir) return;
    try {
      const w = watch(dir, (_event, file) => {
        if (!file || String(file) === 'HEAD' || String(file) === 'HEAD.lock') this.headMoved(env.id);
      });
      w.on('error', () => {
        w.close();
        this.headWatchers.delete(env.id);
      });
      w.unref();
      this.headWatchers.set(env.id, w);
      void this.head(env).then((h) => void (h && !this.heads.has(env.id) && this.heads.set(env.id, h)));
    } catch {
      // Can't watch it: a switch there goes unnoticed.
    }
  }

  private headMoved(envId: string): void {
    const had = this.headTimers.get(envId);
    if (had) clearTimeout(had);
    const t = setTimeout(() => {
      this.headTimers.delete(envId);
      void this.checkHead(envId);
    }, this.deps.headSettleMs ?? 2000);
    t.unref();
    this.headTimers.set(envId, t);
  }

  /** The checkout's HEAD has been still a moment: a switch if it's on something else now, and Workbench didn't do it. */
  private async checkHead(envId: string): Promise<void> {
    const env = this.closed ? undefined : this.deps.repos().find((r) => r.id === envId);
    // Workbench's own switch: when it's done, what it set is taken as where the checkout is.
    if (!env || this.holds.has(envId)) return;
    const dir = this.gitDir(env);
    // Mid-rebase, or still looking at the last move: look again in a moment.
    if (this.checking.has(envId) || (dir && (existsSync(path.join(dir, 'rebase-merge')) || existsSync(path.join(dir, 'rebase-apply'))))) return this.headMoved(envId);
    this.checking.add(envId);
    try {
      const now = await this.head(env);
      if (!now || this.holds.has(envId)) return;
      const was = this.heads.get(envId);
      this.heads.set(envId, now);
      if (!was || was === now) return;
      this.gitCache.delete(envId);
      await this.switched(env, was, now);
    } finally {
      this.checking.delete(envId);
    }
  }

  /** You switched the checkout from `was` to `now`: its prompt, made or brought up to date (or cleared, switched back). */
  private async switched(env: Repo, was: string, now: string): Promise<void> {
    const prev = this.switches.get(env.id) ?? null;
    // Switched back where its prompt started: that prompt goes (a parked agent there may still be offered back in).
    const back = nextSwitch(prev, was, now) === null;
    const move = nextSwitch(prev, was, now) ?? { from: was, to: now };
    const proc = (await this.servers()).find((s) => s.envId === env.id)?.proc ?? null;
    // One not seen before was started on what was there.
    const code = proc ? this.noteServer(env.id, proc, was) : null;
    let parts: Pick<BranchSwitch, 'agent' | 'moveBack'> = { agent: null, moveBack: null };
    try {
      parts = await this.onSwitch(env, was, now, prev);
    } catch {
      // The agent stays as it was; the server's part still asks.
    }
    const sw: BranchSwitch = { at: this.now(), from: move.from, to: now, server: serverOnSwitch(proc, code, move.from, now), agent: parts.agent ?? (back ? null : (prev?.agent ?? null)), moveBack: parts.moveBack };
    if (!worthAsking(sw)) {
      this.switches.delete(env.id);
      return;
    }
    this.switches.set(env.id, sw);
    this.switchNoticed(env, sw);
  }

  /** The branch the checkout's running server was started on, noting it as `branch` if this server is new. */
  private noteServer(envId: string, proc: ServerProcess, branch: string): string {
    const key = `pid:${proc.pid}`;
    const had = this.serverCode.get(envId);
    // One Workbench just started: its branch was noted as it started.
    if (had?.key === 'pending') this.serverCode.set(envId, { key, branch: had.branch });
    else if (had?.key !== key) this.serverCode.set(envId, { key, branch });
    return this.serverCode.get(envId)!.branch;
  }

  /**
   * Runs `work`, a switch Workbench makes itself in the checkout at `dir` (an agent starting or moving
   * in, Resume letting go of a branch): its HEAD moving meanwhile isn't a switch of yours. A prompt
   * about an earlier switch of yours goes (things have moved on); a server's code stays known as
   * current when the commit didn't change (detached where the branch was).
   */
  async ownSwitch<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const there = realPath(dir);
    const envs = this.deps.repos().filter((r) => realPath(r.path) === there);
    const before = await Promise.all(envs.map(async (e) => ({ head: await this.head(e), commit: await this.commit(e) })));
    for (const e of envs) this.holds.set(e.id, (this.holds.get(e.id) ?? 0) + 1);
    try {
      return await work();
    } finally {
      for (const [i, e] of envs.entries()) {
        const now = await this.head(e);
        if (now) this.heads.set(e.id, now);
        this.gitCache.delete(e.id);
        const was = before[i]!;
        if (now && now !== was.head) {
          this.switches.delete(e.id);
          const code = this.serverCode.get(e.id);
          if (code && code.branch === was.head && (await this.commit(e)) === was.commit) this.serverCode.set(e.id, { ...code, branch: now });
        }
        const n = (this.holds.get(e.id) ?? 1) - 1;
        if (n > 0) this.holds.set(e.id, n);
        else this.holds.delete(e.id);
      }
    }
  }

  /** The checkout's switch prompt, if one is up. */
  switchOf(envId: string): BranchSwitch | null {
    return this.switches.get(envId) ?? null;
  }

  /** The agent's part of the checkout's prompt changed (Park it pressed, or it was parked once its turn ended). */
  setSwitchAgent(envId: string, agent: SwitchAgent): void {
    const sw = this.switches.get(envId);
    if (sw) this.switches.set(envId, { ...sw, agent });
  }

  /** Sessions changed: a parked agent offered back in that's no longer parked isn't offered any more. */
  sessionsChanged(parked: (sessionId: string) => boolean): void {
    for (const [id, sw] of this.switches) {
      if (!sw.moveBack || parked(sw.moveBack.sessionId)) continue;
      const next = { ...sw, moveBack: null };
      if (worthAsking(next)) this.switches.set(id, next);
      else this.switches.delete(id);
    }
  }

  /** Your answer about the server (Restart on <branch>, through the restart path; or Leave it), or Dismiss for the whole prompt. */
  answerSwitch(envId: string, answer: 'restart' | 'leave' | 'dismiss'): BranchSwitch | null {
    const env = this.env(envId);
    const sw = this.switches.get(env.id);
    if (!sw) throw new EnvError(404, `Nothing to answer: ${env.name}’s switch was dismissed or switched back.`);
    if (answer === 'dismiss') {
      this.switches.delete(env.id);
      return null;
    }
    if (!sw.server) throw new EnvError(400, `No server was running in ${env.name} when you switched.`);
    if (answer === 'restart') {
      if (sw.server.by !== 'workbench') throw new EnvError(400, `It was started ${sw.server.by === 'rider' ? 'in Rider' : 'outside Workbench'}: restart it there.`);
      this.schedule(env.id, `you switched it to ${sw.to}`, { force: true });
    }
    const next = { ...sw, server: { ...sw.server, answer } };
    this.switches.set(env.id, next);
    return next;
  }

  /** Switch back: the checkout back where the prompt started (refused, changing nothing, if git won't), and the prompt gone. */
  async switchBack(envId: string): Promise<void> {
    const env = this.env(envId);
    const sw = this.switches.get(env.id);
    if (!sw) throw new EnvError(404, `Nothing to switch back: ${env.name}’s switch was dismissed or switched back.`);
    const g = this.deps.git;
    const isBranch = await g.git(env.path, ['show-ref', '--verify', '--quiet', `refs/heads/${sw.from}`]).then(() => true, () => false);
    try {
      await this.ownSwitch(env.path, () => g.git(env.path, isBranch ? ['switch', sw.from] : ['switch', '--detach', sw.from], 30 * 60_000));
    } catch (err) {
      throw new EnvError(409, `Couldn’t switch ${env.name} back to ${sw.from}: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.switches.delete(env.id);
  }

  /** Workbench is stopping: no more watching or restarting. */
  close(): void {
    this.closed = true;
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    for (const w of this.headWatchers.values()) w.close();
    this.headWatchers.clear();
    for (const t of this.headTimers.values()) clearTimeout(t);
    this.headTimers.clear();
    for (const p of this.pending.values()) if (p.timer) clearTimeout(p.timer);
    this.pending.clear();
  }

  /**
   * What's left uncommitted in the checkout (tracked files; new ones are left alone), each in its group
   * (see lingerKind): files its branch changed since origin/<base> count as work.
   */
  async lingering(envId: string): Promise<{ branch: string | null; files: LingeringFile[]; discarded: DiscardedPatch[] }> {
    const env = this.env(envId);
    const g = this.deps.git;
    const [nameStatus, numstat, branch] = await Promise.all([
      g.git(env.path, ['diff', 'HEAD', '--name-status', '-z', '--no-renames'], 2 * 60_000),
      g.git(env.path, ['diff', 'HEAD', '--numstat', '-z', '--no-renames'], 2 * 60_000),
      g.git(env.path, ['branch', '--show-current']).then((s) => s.trim() || null, () => null),
    ]);
    const touched = new Set(
      (await g.git(env.path, ['diff', '--name-only', '-z', `origin/${env.base}...HEAD`], 60_000).catch(() => '')).split('\0').filter(Boolean),
    );
    const counts = new Map<string, { added: number; removed: number }>();
    for (const rec of numstat.split('\0').filter(Boolean)) {
      const [a, r, ...rest] = rec.split('\t');
      counts.set(rest.join('\t'), { added: Number(a) || 0, removed: Number(r) || 0 });
    }
    const parts = nameStatus.split('\0').filter(Boolean);
    const files: LingeringFile[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i]![0];
      const file = parts[i + 1]!;
      if (status !== 'M' && status !== 'D') continue;
      // A material's changed lines tell render-queue churn from a real edit.
      const changed = /\.mat$/i.test(file) && status === 'M' ? (await g.git(env.path, ['diff', 'HEAD', '-U0', '--', file]).catch(() => '')).split('\n').filter((l) => /^[-+](?![-+])/.test(l)).map((l) => l.slice(1)) : undefined;
      const { kind, why } = status === 'D' ? { kind: 'unsure' as const, why: 'deleted, and Unity doesn’t delete files by itself' } : lingerKind(file, { touched: touched.has(file), unityProject: env.unityProject, changed });
      files.push({ path: file, status, kind, why, ...(counts.get(file) ?? { added: 0, removed: 0 }) });
    }
    return { branch, files, discarded: this.discardedList(env.id) };
  }

  /** One lingering file's changes, to look at before throwing them away (at most 200 KB). */
  async lingeringDiff(envId: string, file: string): Promise<string> {
    const env = this.env(envId);
    if (!(await this.lingering(envId)).files.some((f) => f.path === file)) throw new EnvError(404, 'That file has no lingering changes.');
    const text = await this.deps.git.git(env.path, ['diff', 'HEAD', '--', file], 60_000);
    return text.length > 200_000 ? `${text.slice(0, 200_000)}\n… (cut: ${Math.round(text.length / 1000)} KB in all)` : text;
  }

  private discardDir(envId: string): string {
    return path.join(this.deps.dataDir, 'discarded', envId);
  }

  /** Changes thrown away from the checkout, newest first; those over 30 days old are let go. */
  private discardedList(envId: string): DiscardedPatch[] {
    const dir = this.discardDir(envId);
    if (!existsSync(dir)) return [];
    const out: DiscardedPatch[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try {
        const meta = JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as DiscardedPatch;
        if (Date.now() - Date.parse(meta.at) > 30 * 86_400_000) {
          rmSync(path.join(dir, f), { force: true });
          rmSync(path.join(dir, f.replace(/\.json$/, '.patch')), { force: true });
        } else out.push(meta);
      } catch {
        // Unreadable: skipped.
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  /**
   * Throws away lingering changes to `files`, saving them as a patch first (kept 30 days, to bring back).
   * Only files with lingering changes now; anything else asked for is refused.
   */
  async discard(envId: string, files: readonly string[]): Promise<DiscardedPatch> {
    const env = this.env(envId);
    const now = await this.lingering(envId);
    const known = new Set(now.files.map((f) => f.path));
    const pick = [...new Set(files)];
    if (pick.length === 0) throw new EnvError(400, 'Pick at least one file.');
    const stray = pick.find((f) => !known.has(f));
    if (stray) throw new EnvError(400, `${stray} has no lingering changes.`);
    const g = this.deps.git;
    const patch = await g.git(env.path, ['diff', 'HEAD', '--binary', '--', ...pick], 5 * 60_000);
    const at = this.now();
    const name = `${at.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`;
    const dir = this.discardDir(env.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${name}.patch`), patch);
    const meta: DiscardedPatch = { name, at, branch: now.branch, files: pick };
    writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(meta, null, 2));
    await g.git(env.path, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...pick], 5 * 60_000);
    return meta;
  }

  /** Puts changes thrown away back (git apply); refused, changing nothing, if they no longer fit. */
  async restore(envId: string, name: string): Promise<void> {
    const env = this.env(envId);
    if (!/^[\w-]+$/.test(name)) throw new EnvError(400, 'No such patch.');
    const file = path.join(this.discardDir(env.id), `${name}.patch`);
    if (!existsSync(file)) throw new EnvError(404, 'That patch is gone (they’re kept 30 days).');
    try {
      await this.deps.git.git(env.path, ['apply', '--whitespace=nowarn', file], 5 * 60_000);
    } catch (err) {
      throw new EnvError(409, `It doesn’t fit what’s there now, so nothing changed: ${err instanceof Error ? err.message : String(err)}`);
    }
    rmSync(file, { force: true });
    rmSync(path.join(this.discardDir(env.id), `${name}.json`), { force: true });
  }

  private testRun(envId: string): TestRun | null {
    const r = this.testRuns.get(envId);
    return r ? { ...r, live: this.deps.terms.has(TEST_PREFIX + r.id) } : null;
  }

  /** Runs the environment's tests in a terminal, in its folder. One run at a time per environment. */
  runTests(envId: string): TestRun {
    const env = this.env(envId);
    const command = testCommand(env);
    if (!command) throw new EnvError(400, `${env.name} has no tests to run. Set its tests command in its project’s environments.`);
    if (this.testRun(env.id)?.live) throw new EnvError(409, `${env.name}’s tests are already running.`);
    const run: TestRun = { id: randomUUID(), command, startedAt: this.now(), endedAt: null, exitCode: null, live: true };
    this.testRuns.set(env.id, run);
    // Through script(1), so its output is kept (with colours, as a terminal shows it) for after it ends.
    const log = this.testLog(env.id);
    mkdirSync(path.dirname(log), { recursive: true });
    rmSync(log, { force: true });
    const script = 'printf "\\033[2m▶ %s\\033[0m\\n" "$1"; exec script -qF "$2" /bin/zsh -lc "$1"';
    this.deps.terms.spawn(TEST_PREFIX + run.id, { file: '/bin/zsh', args: ['-lc', script, 'tests', command, log], cwd: env.path, env: { ...cleanEnv(), TERM: 'xterm-256color' }, cols: 160, rows: 40 }, { token: '' });
    return run;
  }

  private testLog(envId: string): string {
    return path.join(this.deps.dataDir, 'test-runs', `${envId.replace(/[^\w.-]/g, '_')}.log`);
  }

  /** What the last test run here printed, as plain text (colours and terminal codes taken out), its end if it's long. */
  testOutput(envId: string): string {
    const env = this.env(envId);
    let text = '';
    try {
      text = readFileSync(this.testLog(env.id), 'utf8');
    } catch {
      return '';
    }
    const plain = text
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .replace(/\x1b\][^\x07]*\x07/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/[^\n]*\r(?!\n)/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      // Spinners drawn in place.
      .replace(/^[\u2800-\u28ff\s]+$/gm, '');
    return plain.length > 200_000 ? `… (its start cut)\n${plain.slice(-200_000)}` : plain;
  }

  /** Stops a test run (Ctrl+C, then a hang-up). */
  stopTests(envId: string): void {
    const run = this.testRun(this.env(envId).id);
    if (!run?.live) throw new EnvError(400, 'Its tests aren’t running.');
    this.deps.terms.write(TEST_PREFIX + run.id, '\x03');
    setTimeout(() => this.deps.terms.has(TEST_PREFIX + run.id) && this.deps.terms.hangup(TEST_PREFIX + run.id, 'SIGTERM'), 3000).unref();
  }

  attachTests(runId: string, listener: Listener) {
    return this.deps.terms.attach(TEST_PREFIX + runId, listener);
  }

  typeTests(runId: string, data: string): void {
    this.deps.terms.write(TEST_PREFIX + runId, data);
  }

  resizeTests(runId: string, cols: number, rows: number): void {
    this.deps.terms.resize(TEST_PREFIX + runId, cols, rows);
  }

  /** A run's terminal ended. */
  ended(termId: string, code: number): void {
    if (termId.startsWith(TEST_PREFIX)) {
      const id = termId.slice(TEST_PREFIX.length);
      for (const r of this.testRuns.values()) if (r.id === id) Object.assign(r, { endedAt: this.now(), exitCode: code });
      return;
    }
    const id = termId.slice(TERM_PREFIX.length);
    try {
      this.deps.db.run('UPDATE server_runs SET ended_at = ?, exit_code = ? WHERE id = ? AND ended_at IS NULL', this.now(), code, id);
    } catch {
      // Workbench is stopping and the database is closed; the next start closes the run.
    }
  }

  /** After a restart: runs whose terminal is gone (ended while Workbench was away, untold) are closed. */
  adopt(): void {
    for (const r of this.deps.db.all<RunRow>('SELECT * FROM server_runs WHERE ended_at IS NULL')) {
      if (!this.deps.terms.has(TERM_PREFIX + r.id)) this.deps.db.run('UPDATE server_runs SET ended_at = ? WHERE id = ?', this.now(), r.id);
    }
  }

  attach(runId: string, listener: Listener) {
    return this.deps.terms.attach(TERM_PREFIX + runId, listener);
  }

  type(runId: string, data: string): void {
    this.deps.terms.write(TERM_PREFIX + runId, data);
  }

  resize(runId: string, cols: number, rows: number): void {
    this.deps.terms.resize(TERM_PREFIX + runId, cols, rows);
  }

  solutionPath(envId: string): string {
    const env = this.env(envId);
    if (!env.serverProject) throw new EnvError(400, `${env.name} has no server solution set (its project’s environments).`);
    return path.join(env.path, env.serverProject);
  }

  unityPath(envId: string): string {
    const env = this.env(envId);
    if (!env.unityProject) throw new EnvError(400, `${env.name} has no Unity project set (its project’s environments).`);
    return path.join(env.path, env.unityProject);
  }
}
