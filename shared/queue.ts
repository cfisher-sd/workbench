// The work queue: one for each project, which starts the work items you've marked ready as the
// environments it may use come free. This decides, from what Workbench knows now, which ready item starts
// where and why the rest wait; the server acts on it (server/src/workQueue.ts) and the page shows the
// same answer.
//
// A project's queue is on with `queue: true` at the top of its environments.md, and it uses only the
// environments marked `queue: true` there, in the file's order. A worktree factory is free while it's
// under its limit. A checkout is free while no agent works there, no Claude that left it is still open
// there, and nothing is left uncommitted there (starting would stash or work on top of your changes,
// which the queue never does unattended).

import { holdsWorktree, workSession, type Repo, type Session } from './agents.ts';
import { isWorkItem, projectOf, type Item } from './items.ts';

/** Where a queue may start work: a checkout directly, or a new worktree from it (its factory). */
export interface QueuePlace {
  repoId: string;
  inPlace: boolean;
}

/** A project's queue as its environments.md sets it: on or off, and the places it may use, in order. */
export interface QueueConfig {
  on: boolean;
  places: QueuePlace[];
}

export interface QueueEntry {
  item: Item;
  /** Where it starts now, or null while it waits. */
  start: QueuePlace | null;
  /** Why it waits, when it does. */
  waiting: string | null;
}

/** Work items marked ready that have no agent yet, in your order. */
export function readyItems(items: readonly Item[], sessions: readonly Session[]): Item[] {
  return items.filter((i) => i.kind === 'task' && i.status === 'open' && i.stage === 'ready' && isWorkItem(items, i) && !workSession(sessions, i.id));
}

/**
 * Which ready items start where, and why the others wait. `changes` is each checkout's count of
 * uncommitted changes (null or missing: not known yet, so it isn't used); `queues` is each project's
 * queue, by project id (missing: off).
 */
export function planQueue(
  items: readonly Item[],
  sessions: readonly Session[],
  repos: readonly Repo[],
  changes: Readonly<Record<string, number | null | undefined>>,
  queues: Readonly<Record<string, QueueConfig | undefined>>,
): QueueEntry[] {
  const agents = sessions.filter((s) => s.kind === 'agent' && s.status !== 'failed');
  // What this plan already gives out, so two items don't take the same place.
  const takenCheckouts = new Set<string>();
  const extraTrees = new Map<string, number>();
  const out: QueueEntry[] = [];
  for (const item of readyItems(items, sessions)) {
    const project = projectOf(items, item);
    const queue = project ? queues[project.id] : undefined;
    const wait = (waiting: string) => out.push({ item, start: null, waiting });
    if (!project || !repos.some((r) => r.projectId === project.id)) {
      wait('Its project has no environments.');
      continue;
    }
    if (!queue?.on) {
      wait('Its project’s work queue is off.');
      continue;
    }
    const places = usablePlaces(queue, repos, project.id);
    if (places.length === 0) {
      wait('None of its project’s environments is used by the work queue.');
      continue;
    }
    const why: string[] = [];
    let start: QueuePlace | null = null;
    for (const { repo: r, inPlace } of places) {
      if (!inPlace) {
        const used = agents.filter((s) => holdsWorktree(s, r.id, r.path)).length + (extraTrees.get(r.id) ?? 0);
        if (r.worktreeLimit > 0 && used >= r.worktreeLimit) {
          why.push(`${r.factoryName || `${r.name}’s worktrees`} is at its limit (${used} of ${r.worktreeLimit})`);
          continue;
        }
        extraTrees.set(r.id, (extraTrees.get(r.id) ?? 0) + 1);
        start = { repoId: r.id, inPlace: false };
        break;
      }
      const holder = agents.find((s) => s.inPlace && s.repoId === r.id);
      // One that left with its Claude still open there would edit beside the next.
      const stray = agents.find((s) => s.parked && s.terminal && s.repoId === r.id);
      const n = changes[r.id];
      if (takenCheckouts.has(r.id)) why.push(`another ready item is starting in ${r.name}`);
      else if (holder) why.push(`${holder.ticket ?? `“${holder.title}”`}’s agent works in ${r.name}`);
      else if (stray) why.push(`${stray.ticket ?? `“${stray.title}”`}’s Claude is still open in ${r.name}`);
      else if (n === null || n === undefined) why.push(`can’t tell yet whether ${r.name} has uncommitted changes`);
      else if (n > 0) why.push(`${r.name} has ${n} uncommitted change${n === 1 ? '' : 's'}`);
      else {
        takenCheckouts.add(r.id);
        start = { repoId: r.id, inPlace: true };
        break;
      }
    }
    out.push({ item, start, waiting: start ? null : `${capitalize(why.join('; '))}.` });
  }
  return out;
}

/**
 * The places a project's queue can really start work in, in order, each with its environment: one of
 * the project's own, and either a checkout used in place or one that hosts worktrees. A place ticked
 * but gone, or a factory that makes no worktrees, doesn't count.
 */
export function usablePlaces(config: QueueConfig, repos: readonly Repo[], projectId: string): (QueuePlace & { repo: Repo })[] {
  return config.places.flatMap((p) => {
    const repo = repos.find((r) => r.id === p.repoId && r.projectId === projectId);
    return repo && (p.inPlace || repo.hostsWorktrees) ? [{ ...p, repo }] : [];
  });
}

/** A queue that's on but can never start anything: none of the places it uses is usable. */
export function queueStranded(config: QueueConfig, repos: readonly Repo[], projectId: string): boolean {
  return config.on && usablePlaces(config, repos, projectId).length === 0;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A start the queue made: which item, where, and when. */
export interface QueueStart {
  itemId: string;
  title: string;
  repoId: string;
  inPlace: boolean;
  at: string;
}

/** One project's queue, as its runner reports it. */
export interface ProjectQueueState extends QueueConfig {
  projectId: string;
  /** Starts that failed lately, by item id (each tried again later, or once the item changes). */
  errors: Record<string, { at: string; message: string }>;
  /** What it started lately, newest first (kept in memory, so a restart forgets them). */
  recent: QueueStart[];
}

/** What the queues' runner reports: each project's queue, by project id. */
export interface QueueState {
  projects: Record<string, ProjectQueueState>;
}

/** Each project's config, from what the runner reports. */
export function queueConfigs(state: QueueState): Record<string, QueueConfig> {
  return Object.fromEntries(Object.values(state.projects).map((p) => [p.projectId, { on: p.on, places: p.places }]));
}

/** How one of the places a project's queue uses stands now: free, or what holds it. */
export interface QueuePlaceStatus extends QueuePlace {
  /** The checkout's name, or for worktrees, its factory's. */
  name: string;
  /** The agents there now: the one in a checkout, or a factory's worktrees. */
  agents: Session[];
  /** A factory's limit (0: none); 0 for a checkout. */
  limit: number;
  /** Free for the next ready item. */
  free: boolean;
  /** What holds it, when it isn't free. */
  held: string | null;
}

/**
 * Each place a project's queue uses, in order, and whether it's free: by the same rules planQueue
 * starts work by (a factory under its limit; a checkout with no agent, no Claude left open there and
 * nothing uncommitted).
 */
export function queuePlaceStatuses(
  config: QueueConfig,
  repos: readonly Repo[],
  sessions: readonly Session[],
  changes: Readonly<Record<string, number | null | undefined>>,
): QueuePlaceStatus[] {
  const agents = sessions.filter((s) => s.kind === 'agent' && s.status !== 'failed');
  return config.places.map((p) => {
    const r = repos.find((x) => x.id === p.repoId);
    if (!r) return { ...p, name: p.repoId, agents: [], limit: 0, free: false, held: 'Not one of its environments any more.' };
    if (!p.inPlace) {
      const here = agents.filter((s) => holdsWorktree(s, r.id, r.path));
      const name = r.factoryName || `${r.name}’s worktrees`;
      if (!r.hostsWorktrees) return { ...p, name, agents: here, limit: r.worktreeLimit, free: false, held: 'It makes no worktrees.' };
      const full = r.worktreeLimit > 0 && here.length >= r.worktreeLimit;
      return { ...p, name, agents: here, limit: r.worktreeLimit, free: !full, held: full ? `At its limit (${here.length} of ${r.worktreeLimit}).` : null };
    }
    const holder = agents.find((s) => s.inPlace && s.repoId === r.id);
    const stray = agents.find((s) => s.parked && s.terminal && s.repoId === r.id);
    const n = changes[r.id];
    const base = { ...p, name: r.name, agents: holder ? [holder] : [], limit: 0 };
    if (holder) return { ...base, free: false, held: `${holder.ticket ?? `“${holder.title}”`}’s agent works here.` };
    if (stray) return { ...base, free: false, held: `${stray.ticket ?? `“${stray.title}”`}’s Claude is still open here.` };
    if (n === null || n === undefined) return { ...base, free: false, held: 'Can’t tell yet whether it has uncommitted changes.' };
    if (n > 0) return { ...base, free: false, held: `${n} uncommitted change${n === 1 ? '' : 's'}.` };
    return { ...base, free: true, held: null };
  });
}
