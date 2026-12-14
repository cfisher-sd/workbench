// The work queue: work items you've marked ready, started one by one as their project's environments
// come free. This decides, from what Workbench knows now, which ready item starts where and why the rest
// wait; the server acts on it (server/src/workQueue.ts) and the page shows the same answer.
//
// Where an item may start: a new worktree from one of its project's worktree factories, while the
// factory is under its limit. A project with no factory starts it directly in one of its checkouts, while
// no agent works there and nothing is left uncommitted there (starting would stash or work on top of your
// changes, which the queue never does unattended). A project with a factory waits for room in it rather
// than switching a checkout you may have open.

import { holdsWorktree, workSession, type Repo, type Session } from './agents.ts';
import { isWorkItem, projectOf, type Item } from './items.ts';

export interface QueueEntry {
  item: Item;
  /** Where it starts now, or null while it waits. */
  start: { repoId: string; inPlace: boolean } | null;
  /** Why it waits, when it does. */
  waiting: string | null;
}

/** Work items marked ready that have no agent yet, in your order. */
export function readyItems(items: readonly Item[], sessions: readonly Session[]): Item[] {
  return items.filter((i) => i.kind === 'task' && i.status === 'open' && i.stage === 'ready' && isWorkItem(items, i) && !workSession(sessions, i.id));
}

/**
 * Which ready items start where, and why the others wait. `changes` is each checkout's count of
 * uncommitted changes (null or missing: not known yet, so it isn't used).
 */
export function planQueue(
  items: readonly Item[],
  sessions: readonly Session[],
  repos: readonly Repo[],
  changes: Readonly<Record<string, number | null | undefined>>,
): QueueEntry[] {
  const agents = sessions.filter((s) => s.kind === 'agent' && s.status !== 'failed');
  // What this plan already gives out, so two items don't take the same place.
  const takenCheckouts = new Set<string>();
  const extraTrees = new Map<string, number>();
  const out: QueueEntry[] = [];
  for (const item of readyItems(items, sessions)) {
    const project = projectOf(items, item);
    const mine = project ? repos.filter((r) => r.projectId === project.id) : [];
    if (mine.length === 0) {
      out.push({ item, start: null, waiting: 'Its project has no environments.' });
      continue;
    }
    const why: string[] = [];
    let start: QueueEntry['start'] = null;
    for (const r of mine.filter((x) => x.hostsWorktrees)) {
      const used = agents.filter((s) => holdsWorktree(s, r.id, r.path)).length + (extraTrees.get(r.id) ?? 0);
      if (r.worktreeLimit > 0 && used >= r.worktreeLimit) {
        why.push(`${r.factoryName || `${r.name}’s worktrees`} is at its limit (${used} of ${r.worktreeLimit})`);
        continue;
      }
      extraTrees.set(r.id, (extraTrees.get(r.id) ?? 0) + 1);
      start = { repoId: r.id, inPlace: false };
      break;
    }
    if (!start && !mine.some((x) => x.hostsWorktrees)) {
      for (const r of mine) {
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
    }
    out.push({ item, start, waiting: start ? null : `${capitalize(why.join('; '))}.` });
  }
  return out;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** What the queue's runner reports: starts that failed lately (each tried again later, or once the item changes). */
export interface QueueState {
  errors: Record<string, { at: string; message: string }>;
}
