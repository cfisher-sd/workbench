// Environments: your checkouts (cube, cube2) as places to run things: the local server, from the run
// configurations Rider keeps in the repo, and Unity. Pure parts: reading those run configurations and
// the env files they name, and what the Environments tab shows.

import type { BranchSwitch } from './branchSwitch.ts';

/** A Rider .NET project run configuration (`Backend/.run/*.run.xml`), with $PROJECT_DIR$ filled in. */
export interface RunConfig {
  name: string;
  /** The .csproj to build first. */
  project: string;
  /** What runs, and where. */
  exe: string;
  workDir: string;
  args: string;
  /** Variables set in the configuration itself. */
  envs: Record<string, string>;
  /** Env files it reads (absolute), in order. */
  envFiles: string[];
  /** Whether it inherits Workbench's environment (Rider's "include system environment variables"). */
  passParentEnvs: boolean;
}

const ENTITIES: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };
const unxml = (s: string) => s.replace(/&(quot|amp|lt|gt|apos|#\d+);/g, (_m, e: string) => (e.startsWith('#') ? String.fromCharCode(Number(e.slice(1))) : ENTITIES[e]!));
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? unxml(m[1]!) : null;
};

/** Reads a run configuration; null unless it's a .NET project one with a project and an exe. */
export function parseRunConfig(xml: string, projectDir: string): RunConfig | null {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '');
  const conf = /<configuration\b[^>]*>/.exec(text)?.[0];
  if (!conf || attr(conf, 'type') !== 'DotNetProject') return null;
  const name = attr(conf, 'name');
  const opt: Record<string, string> = {};
  for (const m of text.matchAll(/<option\b[^>]*\/>/g)) {
    const n = attr(m[0], 'name');
    const v = attr(m[0], 'value');
    if (n && v !== null) opt[n] = v;
  }
  const dir = (s: string) => s.replaceAll('$PROJECT_DIR$', projectDir.replace(/\/+$/, ''));
  const envs: Record<string, string> = {};
  for (const m of text.matchAll(/<env\b[^>]*\/>/g)) {
    const n = attr(m[0], 'name');
    const v = attr(m[0], 'value');
    if (n) envs[n] = dir(v ?? '');
  }
  if (!name || !opt.PROJECT_PATH || !opt.EXE_PATH) return null;
  return {
    name,
    project: dir(opt.PROJECT_PATH),
    exe: dir(opt.EXE_PATH),
    workDir: dir(opt.WORKING_DIRECTORY || opt.EXE_PATH.replace(/\/[^/]*$/, '')),
    args: opt.PROGRAM_PARAMETERS ?? '',
    envs,
    envFiles: (opt.ENV_FILE_PATHS ?? '')
      .split(';')
      .map((f) => dir(f.trim()))
      .filter(Boolean),
    passParentEnvs: opt.PASS_PARENT_ENVS !== '0',
  };
}

/** A dotenv file: KEY=VALUE lines (`export ` allowed, quotes taken off), comments and blanks skipped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2]!;
    const q = /^(["'])(.*)\1$/.exec(v);
    if (q) v = q[1] === '"' ? q[2]!.replace(/\\n/g, '\n').replace(/\\(["\\])/g, '$1') : q[2]!;
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]!] = v;
  }
  return out;
}

/** `ps`'s elapsed time ([[dd-]hh:]mm:ss) in seconds. */
export function elapsedSeconds(etime: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** One run of an environment's server that Workbench started. */
export interface ServerRun {
  id: string;
  envId: string;
  config: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  /** Its terminal is still open (building or running). */
  live: boolean;
}

/** A server process running from an environment's checkout, whoever started it. */
export interface ServerProcess {
  pid: number;
  by: 'workbench' | 'rider' | 'other';
  /** When it started. */
  since: string;
  /** Which run configuration's program it is. */
  exe: string;
}

export interface EnvironmentInfo {
  id: string;
  name: string;
  path: string;
  /** The branch it's on, or the commit if it's detached; null if git couldn't say. */
  branch: string | null;
  detached: boolean;
  /** Detached: the branches whose tip it's at (a branch tested there by commit, since its checkout hosts the worktree). */
  heads: string[];
  /** Files changed (tracked only). */
  changes: number | null;
  /** Its sparse-checkout patterns (`git sparse-checkout list`); null when it's a full checkout. */
  sparse: string[] | null;
  /** What kind it is: a Unity checkout (cube), one serving a web app (Workbench), or a plain one. */
  kind: 'unity' | 'app' | 'plain';
  unity: { project: string; open: boolean } | null;
  /** The web app it serves, and whether it answers now. */
  app: { url: string; up: boolean } | null;
  /** The server's solution, relative, if it has one. */
  solution: string | null;
  /** Rider's run configurations for the server, by name. */
  configs: string[];
  server: ServerProcess | null;
  /** Workbench's runs, newest first; a live one is building or running in its terminal. */
  runs: ServerRun[];
  /**
   * Its server restarts by itself when an agent takes the checkout, and when its code or content changes
   * (once they settle, and once the agent there ends its turn). The last time it did, and why; or why it
   * couldn't (started in Rider, say).
   */
  autoRestart: { at: string; why: string; error: string | null } | null;
  /**
   * The branch whose code its running server runs, when the checkout has since been switched off it by
   * hand (and the server not restarted); null otherwise.
   */
  staleServer: string | null;
  /** Its branch was switched by hand: the one prompt about it (see shared/branchSwitch.ts); null when there's none. */
  switched: BranchSwitch | null;
  /** A worktree an agent works in: the checkout it's a worktree of, and the agent's session; null for a checkout. */
  worktree: { of: string; sessionId: string } | null;
  /** How its tests run (the project's command, or `dotnet test` of the server solution), and the last run here; null when it has none. */
  tests: { command: string; run: TestRun | null } | null;
}

/** A run of an environment's tests, in a terminal while it runs. Kept until Workbench restarts. */
export interface TestRun {
  id: string;
  command: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  live: boolean;
}

/** The command an environment's tests run with: its own, else `dotnet test` of a Unity checkout's server solution; null for none. */
export function testCommand(env: { kind: 'unity' | 'web'; test: string; serverProject: string }): string | null {
  if (env.test.trim()) return env.test.trim();
  if (env.kind === 'unity' && env.serverProject) return `dotnet test ${shellQuote(env.serverProject)}`;
  return null;
}

/** A word for zsh, quoted only when it needs it. */
export function shellQuote(s: string): string {
  return /^[\w./@%+=:,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * What a checkout holds, in words, from its sparse-checkout patterns (null: a full checkout). Cone mode
 * lists folders it has ("only Backend, Tools"); a pattern list that takes everything ("/*") and leaves
 * some out says what's left out ("all but CubeUnity/Assets/Cards").
 */
export function sparseSummary(patterns: readonly string[] | null): string {
  if (patterns === null) return 'Full checkout: the whole repo.';
  const clean = (p: string) => p.replace(/^!?\/+/, '').replace(/\/+\*?$/, '');
  if (patterns.some((p) => p.trim() === '/*')) {
    const out = patterns.filter((p) => p.startsWith('!')).map(clean).filter(Boolean);
    return out.length === 0 ? 'Full checkout: the whole repo.' : `Sparse checkout: all but ${out.join(', ')}.`;
  }
  const dirs = patterns.map(clean).filter(Boolean);
  return dirs.length === 0 ? 'Sparse checkout: only the files at the root.' : `Sparse checkout: only ${dirs.join(', ')} (and the files at the root).`;
}
