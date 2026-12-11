// A thread's work items in buckets by their Jira status: To do, In progress, Done. Jira decides the
// bucket; you decide the order within one (kept as the tasks' order among their siblings).

import type { JiraTicket } from './jira.ts';
import type { Item } from './items.ts';

export type WorkBucket = 'todo' | 'doing' | 'done';
export const WORK_BUCKETS: readonly { bucket: WorkBucket; title: string }[] = [
  { bucket: 'todo', title: 'To do' },
  { bucket: 'doing', title: 'In progress' },
  { bucket: 'done', title: 'Done' },
];

/** Where a work item goes: by its ticket's status category, else (Jira not heard from) by its own status. */
export function workBucket(item: Pick<Item, 'status'>, ticket: Pick<JiraTicket, 'category' | 'missing'> | undefined): WorkBucket {
  if (ticket && !ticket.missing) return ticket.category === 'done' ? 'done' : ticket.category === 'indeterminate' ? 'doing' : 'todo';
  return item.status === 'open' ? 'todo' : 'done';
}

/**
 * The move that puts `id` just before or after `target` (in the same bucket), as a step among its
 * siblings (tasks under the same parent with the same status), for /api/items/:id/move. 0: no move.
 */
export function workMoveDelta(items: readonly Item[], id: string, target: string, after: boolean): number {
  const item = items.find((i) => i.id === id);
  if (!item || id === target) return 0;
  const siblings = items.filter((i) => i.parentId === item.parentId && i.kind === item.kind && i.status === item.status);
  const from = siblings.findIndex((i) => i.id === id);
  const at = siblings.findIndex((i) => i.id === target);
  if (from < 0 || at < 0) return 0;
  // Where it lands among the others once it's lifted out.
  const to = (at > from ? at - 1 : at) + (after ? 1 : 0);
  return to - from;
}
