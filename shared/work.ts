// A thread's work items in buckets by their Jira status: To do, Ready to go, In progress, Ready for QA,
// Done. Jira decides the bucket, except that a To do one you've marked ready to go (its brief is set, so
// the work queue may start it) sits in Ready to go; you decide the order within one (kept as the tasks'
// order among their siblings).

import type { JiraTicket } from './jira.ts';
import type { Item } from './items.ts';

export type WorkBucket = 'todo' | 'ready' | 'doing' | 'qa' | 'done';
export const WORK_BUCKETS: readonly { bucket: WorkBucket; title: string }[] = [
  { bucket: 'todo', title: 'To do' },
  { bucket: 'ready', title: 'Ready to go' },
  { bucket: 'doing', title: 'In progress' },
  { bucket: 'qa', title: 'Ready for QA' },
  { bucket: 'done', title: 'Done' },
];

/**
 * Where an in-progress ticket is past the coding, from its status's name (workflows name them their own
 * way): 'qa' waiting on or in QA ("Ready for QA", "In QA", "Testing"), 'review' its pull request in
 * review ("Ready For Review", "In PR", "Code Review"); else null.
 */
export function ticketStage(t: Pick<JiraTicket, 'status' | 'category'>): 'review' | 'qa' | null {
  if (t.category !== 'indeterminate') return null;
  if (/\bqa\b|\btest(ing)?\b|\bverif/i.test(t.status)) return 'qa';
  if (/\breview\b|\bpr\b|pull request/i.test(t.status)) return 'review';
  return null;
}

/**
 * Where a work item goes: by its ticket's status, else (Jira not heard from) by its own status. One not
 * yet started (its ticket To do, or its own stage) that's marked ready to go goes in Ready to go.
 */
export function workBucket(item: Pick<Item, 'status'> & Partial<Pick<Item, 'stage'>>, ticket: Pick<JiraTicket, 'status' | 'category' | 'missing'> | undefined): WorkBucket {
  if (ticket && !ticket.missing) {
    if (ticket.category === 'done') return 'done';
    if (ticket.category === 'new') return item.status === 'open' && item.stage === 'ready' ? 'ready' : 'todo';
    return ticketStage(ticket) === 'qa' ? 'qa' : 'doing';
  }
  // Its own (no ticket): where you put it.
  if (item.status !== 'open') return 'done';
  if (item.stage === 'ready') return 'ready';
  return item.stage === 'doing' || item.stage === 'blocked' ? 'doing' : 'todo';
}

/** A ticket's key as a whole word in a PR's title or branch ("SNAP-12" isn't in "snap-123-fix"). */
export function mentionsKey(text: string, key: string): boolean {
  const k = key.replace(/[^A-Za-z0-9-]/g, '');
  return k !== '' && new RegExp(`(^|[^A-Za-z0-9])${k}(?![0-9])`, 'i').test(text);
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
