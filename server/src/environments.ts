// Environments: checkouts with a server solution or a Unity project (Settings → Agents), as places to run
// things. The server runs from Rider's run configurations in the repo, in the terminal host (so it keeps
// going while Workbench restarts), and can be stopped whoever started it, Rider included.

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Repo } from '../../shared/agents.ts';
import { elapsedSeconds, parseEnvFile, parseRunConfig, type EnvironmentInfo, type RunConfig, type ServerProcess, type ServerRun } from '../../shared/environments.ts';
import type { Db } from './db.ts';
import { cleanEnv, run as runCmd, type Runner } from './exec.ts';
import type { Git } from './git.ts';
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
const KEEP_RUNS = 20;

interface Deps {
  db: Db;
  git: Git;
  terms: Terminals;
  repos: () => readonly Repo[];
  run?: Runner;
  now?: () => string;
  /** Stopping a server: how long it gets to exit before it's killed. */
  graceMs?: number;
}

type RunRow = { id: string; env_id: string; config: string; started_at: string; ended_at: string | null; exit_code: number | null };

export class EnvironmentService {
  private readonly deps: Deps;
  private readonly sh: Runner;
  private readonly now: () => string;
  /** Git's answers per checkout for a few seconds: the tab asks often, and a big repo's status is slow. */
  private readonly gitCache = new Map<string, { at: number; branch: string | null; detached: boolean; heads: string[]; changes: number | null; sparse: string[] | null }>();

  constructor(deps: Deps) {
    this.deps = deps;
    this.sh = deps.run ?? runCmd;
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  static isTerm(id: string): boolean {
    return id.startsWith(TERM_PREFIX);
  }

  private envs(): Repo[] {
    return this.deps.repos().filter((r) => r.serverProject || r.unityProject);
  }

  private env(id: string): Repo {
    const e = this.envs().find((r) => r.id === id);
    if (!e) throw new EnvError(404, 'No such environment. Set a server solution or Unity project for the checkout in Settings → Agents.');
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
    const servers = await this.servers();
    return Promise.all(
      this.envs().map(async (e): Promise<EnvironmentInfo> => {
        const g = await this.gitState(e);
        const unityDir = e.unityProject ? path.join(e.path, e.unityProject) : null;
        return {
          id: e.id,
          name: e.name,
          path: e.path,
          branch: g.branch,
          detached: g.detached,
          heads: g.heads,
          changes: g.changes,
          sparse: g.sparse,
          unity: unityDir ? { project: e.unityProject, open: (await runningEditor(unityDir)) !== null } : null,
          solution: e.serverProject || null,
          configs: this.configs(e).map((c) => c.name),
          server: servers.find((s) => s.envId === e.id)?.proc ?? null,
          runs: this.runs(e.id),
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

  /** A run's terminal ended. */
  ended(termId: string, code: number): void {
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
    if (!env.serverProject) throw new EnvError(400, `${env.name} has no server solution set (Settings → Agents).`);
    return path.join(env.path, env.serverProject);
  }

  unityPath(envId: string): string {
    const env = this.env(envId);
    if (!env.unityProject) throw new EnvError(400, `${env.name} has no Unity project set (Settings → Agents).`);
    return path.join(env.path, env.unityProject);
  }
}
