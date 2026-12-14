// A project's environments, kept in its folder as `environments.md`: the checkouts its agents work in
// (hard environments, one agent at a time) and the factories that make a worktree for each agent.
//
//   ---
//   queue: true             # the project's work queue is on (see shared/queue.ts)
//   environments:
//     - id: cube
//       type: unity
//       path: /Users/me/code/cube
//       unity: CubeUnity
//       server: Backend/CubeBackend.sln
//       base: main
//       prefix: me/
//     - id: workbench
//       type: web
//       path: /Users/me/code/workbench
//       url: http://localhost:4646
//       test: npm test
//       queue: true         # the work queue may start work items here
//     - id: cube2-worktrees
//       type: worktrees
//       from: cube2
//       limit: 4
//       sparse: [Backend, CubeUnity/Assets/Code]
//     - id: workbench-worktrees
//       type: worktrees
//       from: workbench
//       limit: 3
//       land: true          # its agents land their own work on main (tests first), then finish
//       setup: npm ci       # run in each new worktree before Claude starts
//       queue: true
//   ---
//
//   Notes, in markdown.
//
// The type decides how an environment behaves: an agent in a Unity checkout gets a branch of its own (so
// you can open it in Unity and the agent can use the Unity tools); an agent in a web app's checkout stays
// on its branch (main), one at a time; a worktree is never opened in Unity. Workbench builds its list of
// checkouts (`Repo`s) from every project's file.

import { parse, stringify } from 'yaml';
import { cleanAppUrl, cleanDirs, slugify, type Repo, type SparsePreset } from './agents.ts';
import type { QueuePlace } from './queue.ts';

export const ENVIRONMENTS_FILE = 'environments.md';

export type HardType = 'unity' | 'web';
export type EnvType = HardType | 'worktrees';
export const ENV_TYPES: readonly EnvType[] = ['unity', 'web', 'worktrees'];

/** A checkout: one fixed folder, one agent at a time. */
export interface HardEnv {
  id: string;
  type: HardType;
  name: string;
  path: string;
  /** Unity: the Unity project inside the checkout, like `CubeUnity`. */
  unityProject: string;
  /** Unity: the server's solution inside the checkout, like `Backend/CubeBackend.sln`. */
  serverProject: string;
  /** Web: the app's address, like `http://localhost:4646`. */
  url: string;
  /** The command that runs its tests, in the checkout (a worktree runs it in itself). Empty: `dotnet test` of the server solution, for Unity; none for web. */
  test: string;
  /** What a new branch starts from, as a remote branch. */
  base: string;
  /** Put before every branch name, like `me/`. */
  prefix: string;
  /** The work queue may start work items directly in it (while it's free and clean). */
  queue: boolean;
}

/** Makes a worktree of one of the project's checkouts for each agent, and removes it when its work is done. */
export interface Factory {
  id: string;
  type: 'worktrees';
  name: string;
  /** The checkout it makes worktrees of. */
  from: string;
  /** Where they go; empty means `<checkout>-worktrees` beside it. */
  folder: string;
  /** How many may exist at once. */
  limit: number;
  /** Sparse worktrees: only these folders (and the files at the root); empty for full ones. */
  sparse: string[];
  presets: SparsePreset[];
  /**
   * Its agents land their own work: once done they rebase on the base, run the checkout's tests, push to
   * origin/<base>, and finish (the work item done, the worktree removed). Off: they commit on their
   * branch and you review it (a pull request, say).
   */
  land: boolean;
  /** Run in each new worktree before Claude starts, like `npm ci`; empty for nothing. */
  setup: string;
  /** The work queue may start work items in new worktrees from it (while it's under its limit). */
  queue: boolean;
}

export type Environment = HardEnv | Factory;

export interface ProjectEnvironments {
  projectId: string;
  projectTitle: string;
  environments: Environment[];
  /** The project's work queue is on: it starts ready work items in the environments that opt in. */
  queue: boolean;
  /** The file's notes, below its frontmatter. */
  notes: string;
}

export const DEFAULT_LIMIT = 4;
export const MAX_LIMIT = 20;

const isFactory = (e: Environment): e is Factory => e.type === 'worktrees';
export const hardEnvs = (envs: readonly Environment[]): HardEnv[] => envs.filter((e): e is HardEnv => !isFactory(e));
export const factories = (envs: readonly Environment[]): Factory[] => envs.filter(isFactory);

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const absPath = (v: unknown) => {
  const p = str(v, 500).replace(/(.)\/+$/, '$1');
  return p.startsWith('/') && !p.includes('\0') ? p : '';
};
const envId = (v: unknown, name: string) => {
  const id = str(v, 40).toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) ? id : slugify(name || 'env', 40);
};
const oneDir = (v: unknown) => cleanDirs([v])[0] ?? '';

function cleanPresets(raw: unknown): SparsePreset[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((p) => {
      const o = (p ?? {}) as Record<string, unknown>;
      const name = str(o.name, 40);
      const dirs = cleanDirs(o.dirs);
      return name && dirs.length > 0 ? [{ name, dirs }] : [];
    })
    .slice(0, 20);
}

/**
 * One environment as written or sent, cleaned; null when it can't be one (no path, no source). Takes the
 * file's names (`unity`, `server`, `from`…) and the API's (`unityProject`, `serverProject`) alike.
 */
export function cleanEnvironment(raw: unknown): Environment | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const type = ENV_TYPES.find((t) => t === r.type) ?? null;
  if (!type) return null;
  if (type === 'worktrees') {
    const from = str(r.from, 40).toLowerCase();
    if (!from) return null;
    const name = str(r.name, 60) || `Worktrees of ${from}`;
    const limit = Math.round(Number(r.limit));
    const folder = absPath(r.folder);
    return {
      id: envId(r.id, `${from}-worktrees`),
      type,
      name,
      from,
      folder,
      limit: Number.isFinite(limit) && limit >= 1 ? Math.min(limit, MAX_LIMIT) : DEFAULT_LIMIT,
      sparse: cleanDirs(r.sparse),
      presets: cleanPresets(r.presets),
      land: r.land === true,
      setup: str(r.setup, 300).replace(/[\n\r]/g, ' '),
      queue: r.queue === true,
    };
  }
  const path = absPath(r.path);
  if (!path) return null;
  const name = str(r.name, 60) || path.split('/').filter(Boolean).pop() || 'checkout';
  return {
    id: envId(r.id, name),
    type,
    name,
    path,
    unityProject: type === 'unity' ? oneDir(r.unity ?? r.unityProject) : '',
    serverProject: type === 'unity' ? oneDir(r.server ?? r.serverProject) : '',
    url: type === 'web' ? cleanAppUrl(r.url) : '',
    test: str(r.test, 300).replace(/[\n\r]/g, ' '),
    base: str(r.base, 100).replace(/^origin\//, '') || 'main',
    prefix: str(r.prefix ?? r.branchPrefix, 40).toLowerCase().replace(/[^a-z0-9._/-]/g, ''),
    queue: r.queue === true,
  };
}

/** A project's list, cleaned: bad entries dropped, repeated ids made unique. */
export function cleanEnvironments(raw: unknown): Environment[] {
  const out: Environment[] = [];
  for (const x of Array.isArray(raw) ? raw.slice(0, 30) : []) {
    const e = cleanEnvironment(x);
    if (!e) continue;
    let id = e.id;
    for (let n = 2; out.some((o) => o.id === id); n++) id = `${e.id.slice(0, 36)}-${n}`;
    out.push({ ...e, id });
  }
  return out;
}

/**
 * Reads `environments.md`: its frontmatter's list (broken frontmatter is an empty one), whether the
 * project's work queue is on, and its notes.
 */
export function parseEnvironmentsFile(text: string): { environments: Environment[]; queue: boolean; notes: string } {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = src.match(/^---\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/);
  let list: unknown = [];
  let queue = false;
  if (m) {
    try {
      const front = parse(m[1]!) as Record<string, unknown> | null;
      list = front && typeof front === 'object' ? front.environments : [];
      queue = !!front && typeof front === 'object' && front.queue === true;
    } catch {
      list = [];
    }
  }
  return { environments: cleanEnvironments(list), queue, notes: (m ? src.slice(m[0].length) : src).trim() };
}

/** The file for a list. Fields left at their defaults are left out. */
export function writeEnvironmentsFile(envs: readonly Environment[], notes = '', queue = false): string {
  const entries = envs.map((e) => {
    const o: Record<string, unknown> = { id: e.id, type: e.type };
    if (e.type === 'worktrees') {
      if (e.name !== `Worktrees of ${e.from}`) o.name = e.name;
      o.from = e.from;
      if (e.folder) o.folder = e.folder;
      o.limit = e.limit;
      if (e.sparse.length > 0) o.sparse = e.sparse;
      if (e.presets.length > 0) o.presets = e.presets;
      if (e.land) o.land = true;
      if (e.setup) o.setup = e.setup;
      if (e.queue) o.queue = true;
      return o;
    }
    if (e.name !== e.id) o.name = e.name;
    o.path = e.path;
    if (e.unityProject) o.unity = e.unityProject;
    if (e.serverProject) o.server = e.serverProject;
    if (e.url) o.url = e.url;
    if (e.test) o.test = e.test;
    if (e.base !== 'main') o.base = e.base;
    if (e.prefix) o.prefix = e.prefix;
    if (e.queue) o.queue = true;
    return o;
  });
  const body = notes.trim();
  const front = queue ? { queue: true, environments: entries } : { environments: entries };
  return `---\n${stringify(front, { lineWidth: 0 })}---\n` + (body ? `\n${body}\n` : '');
}

/** What's wrong with one project's list, given every other project's, in words; null when nothing is. */
export function envProblem(envs: readonly Environment[], others: readonly ProjectEnvironments[]): string | null {
  const hard = hardEnvs(envs);
  const realish = (p: string) => p.replace(/\/+$/, '').toLowerCase();
  for (const [i, e] of hard.entries()) {
    const twin = hard.slice(0, i).find((o) => realish(o.path) === realish(e.path));
    if (twin) return `${e.name} and ${twin.name} are the same folder. An environment has a folder of its own.`;
  }
  for (const p of others) {
    for (const o of p.environments) {
      if (envs.some((e) => e.id === o.id)) return `${p.projectTitle} already has an environment called ${o.id}. Give this one another id.`;
      if (o.type === 'worktrees') continue;
      const mine = hard.find((e) => realish(e.path) === realish(o.path));
      if (mine) return `${mine.path} is already ${p.projectTitle}’s ${o.name}. A checkout belongs to one project.`;
    }
  }
  const sources = new Set<string>();
  for (const f of factories(envs)) {
    const from = hard.find((e) => e.id === f.from);
    if (!from) return `${f.name} makes worktrees of ${f.from}, which isn’t one of this project’s checkouts.`;
    if (sources.has(f.from)) return `${from.name} has two worktree factories. One is enough.`;
    sources.add(f.from);
  }
  return null;
}

/** Every project's checkouts as Workbench's repos, each with its factory's rules folded in. */
export function reposFrom(projects: readonly ProjectEnvironments[]): Repo[] {
  const out: Repo[] = [];
  for (const p of projects) {
    for (const e of hardEnvs(p.environments)) {
      if (out.some((r) => r.id === e.id)) continue;
      const f = factories(p.environments).find((x) => x.from === e.id) ?? null;
      out.push({
        id: e.id,
        name: e.name,
        path: e.path,
        projectId: p.projectId,
        kind: e.type,
        hostsWorktrees: !!f,
        factoryName: f?.name ?? '',
        worktreeLimit: f?.limit ?? 0,
        worktreeRoot: f?.folder ?? '',
        base: e.base,
        branchPrefix: e.prefix,
        sparse: !!f && f.sparse.length > 0,
        defaultDirs: f?.sparse ?? [],
        presets: f?.presets ?? [],
        unityProject: e.unityProject,
        serverProject: e.serverProject,
        appUrl: e.url,
        test: e.test,
        agentBranch: e.type === 'web' ? 'current' : 'new',
        land: !!f?.land,
        setup: f?.setup ?? '',
        queueInPlace: e.queue,
        queueWorktrees: !!f?.queue,
      });
    }
  }
  return out;
}

/**
 * Where a project's work queue may start work items: its opted-in environments, in the file's order (a
 * checkout directly, a factory as a new worktree from its checkout).
 */
export function queuePlaces(p: Pick<ProjectEnvironments, 'environments'>): QueuePlace[] {
  const hard = hardEnvs(p.environments);
  return p.environments.flatMap((e): QueuePlace[] => {
    if (!e.queue) return [];
    if (e.type !== 'worktrees') return [{ repoId: e.id, inPlace: true }];
    return hard.some((h) => h.id === e.from) ? [{ repoId: e.from, inPlace: false }] : [];
  });
}

/**
 * A repo as it was set up in Settings, as environments: a Unity checkout if it has a Unity project or a
 * server solution, else a web app's; and a factory if it made worktrees (not for a web app's, unless it's
 * the only place its agents worked). For the one-time move out of Settings.
 */
export function environmentsFromRepo(r: Record<string, unknown>, opts: { ownUrl?: string; ownPath?: string } = {}): Environment[] {
  const path = absPath(r.path);
  if (!path) return [];
  const unity = !!(str(r.unityProject) || str(r.serverProject));
  const own = !!opts.ownPath && path === opts.ownPath.replace(/\/+$/, '');
  const hard = cleanEnvironment({
    ...r,
    type: unity ? 'unity' : 'web',
    url: str(r.appUrl) || (own ? opts.ownUrl : ''),
  });
  if (!hard || hard.type === 'worktrees') return [];
  const out: Environment[] = [hard];
  const makes = r.hostsWorktrees !== false && (unity || r.agentBranch !== 'current');
  if (makes && !(own && !unity)) {
    const f = cleanEnvironment({
      type: 'worktrees',
      id: `${hard.id}-worktrees`,
      from: hard.id,
      name: `Worktrees of ${hard.name}`,
      folder: r.worktreeRoot,
      limit: DEFAULT_LIMIT,
      sparse: r.sparse === true ? r.defaultDirs : [],
      presets: r.presets,
      land: r.land === true,
      setup: r.setup ?? '',
    });
    if (f) out.push(f);
  }
  return out;
}
