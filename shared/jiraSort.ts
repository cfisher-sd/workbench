// Auto-sort: a suggested home for each ticket in the Jira inbox, from Jira's hierarchy
// (initiative → epic → story → sub-task) and the items you've already linked. Pure: the page shows the
// suggestions and the server applies the same ones when you accept.
//
// For each inbox ticket, walk up its parents:
// - A parent is on one of your open initiatives → a task under it (an initiative, if the ticket is an
//   epic or above).
// - A parent is on one of your open tasks → add the ticket to that task.
// - Its parent is itself new in the inbox, and it's a sub-task → add it to whatever that parent becomes.
// Nothing linked above it:
// - Its epic has two or more new tickets (or the epic is new too) → a new initiative for the epic, with
//   them as tasks under it.
// - It's an epic or above → a new initiative.
// - Otherwise → a task on its own.

import type { Item } from './items.ts';
import type { JiraTicket } from './jira.ts';

export type Placement =
  | { type: 'task' }
  | { type: 'initiative'; parentId: string | null }
  | { type: 'under'; parentId: string }
  | { type: 'join'; itemId: string }
  /** Add to the item another inbox ticket becomes. */
  | { type: 'withTicket'; ticket: string }
  /** A task under the initiative for this epic, made from the epic if there isn't one. */
  | { type: 'group'; epic: string };

export interface Suggestion {
  key: string;
  placement: Placement;
  /** Where it goes, in words: "Task under “Shop revamp”". */
  label: string;
  /** Why: "Its Epic SNAP-40 is on “Shop revamp”". */
  reason: string;
}

const MAX_DEPTH = 5;

/** The open item that best holds a ticket: an initiative over a task. */
export function homeOf(items: readonly Item[], key: string): Item | null {
  const holding = items.filter((i) => i.status === 'open' && i.links.some((l) => l.type === 'jira' && l.key === key));
  return holding.find((i) => i.kind === 'initiative') ?? holding[0] ?? null;
}

function ancestors(t: JiraTicket, tickets: Readonly<Record<string, JiraTicket>>): JiraTicket[] {
  const out: JiraTicket[] = [];
  let cur = t.parent ? tickets[t.parent] : undefined;
  while (cur && out.length < MAX_DEPTH && !out.includes(cur) && cur !== t) {
    out.push(cur);
    cur = cur.parent ? tickets[cur.parent] : undefined;
  }
  return out;
}

/** The nearest epic-or-above ticket over this one. */
function epicOf(t: JiraTicket, tickets: Readonly<Record<string, JiraTicket>>): JiraTicket | null {
  return ancestors(t, tickets).find((a) => a.level >= 1) ?? null;
}

const quote = (s: string) => `“${s.length > 60 ? `${s.slice(0, 59)}…` : s}”`;

export function suggestPlacements(inbox: readonly string[], tickets: Readonly<Record<string, JiraTicket>>, items: readonly Item[]): Suggestion[] {
  const inInbox = new Set(inbox);
  const titleOf = (id: string) => items.find((i) => i.id === id)?.title ?? 'an item';

  // Epics with no home, and the inbox tickets under each.
  const groups = new Map<string, string[]>();
  for (const key of inbox) {
    const t = tickets[key];
    if (!t) continue;
    const ups = ancestors(t, tickets);
    if (ups.some((a) => homeOf(items, a.key))) continue;
    const epic = epicOf(t, tickets);
    if (epic && !homeOf(items, epic.key)) groups.set(epic.key, [...(groups.get(epic.key) ?? []), key]);
  }
  const grouped = (epic: string) => (groups.get(epic)?.length ?? 0) >= 2 || inInbox.has(epic);

  const out: Suggestion[] = [];
  for (const key of inbox) {
    const t = tickets[key];
    if (!t) continue;
    out.push({ key, ...place(t) });
  }
  return out;

  function place(t: JiraTicket): Omit<Suggestion, 'key'> {
    const ups = ancestors(t, tickets);
    for (const a of ups) {
      const home = homeOf(items, a.key);
      if (!home) continue;
      const why = `${a.key === t.parent ? 'Its parent' : `Its ${a.issueType}`} ${a.key} is on ${quote(home.title)}`;
      if (home.kind === 'task') return { placement: { type: 'join', itemId: home.id }, label: `Add to task ${quote(home.title)}`, reason: why };
      if (t.level >= 1) return { placement: { type: 'initiative', parentId: home.id }, label: `Initiative under ${quote(home.title)}`, reason: why };
      return { placement: { type: 'under', parentId: home.id }, label: `Task under ${quote(home.title)}`, reason: why };
    }
    const parent = t.parent ? tickets[t.parent] : undefined;
    if (parent && t.level < 0 && inInbox.has(parent.key)) {
      return { placement: { type: 'withTicket', ticket: parent.key }, label: `Add to ${parent.key}’s item`, reason: `Sub-task of ${parent.key}, which is new too` };
    }
    if (t.level >= 1 && grouped(t.key)) {
      const n = groups.get(t.key)?.length ?? 0;
      return { placement: { type: 'initiative', parentId: null }, label: 'New initiative', reason: `${t.issueType} with ${n} new ticket${n === 1 ? '' : 's'} under it` };
    }
    const epic = epicOf(t, tickets);
    if (epic && grouped(epic.key)) {
      const n = groups.get(epic.key)?.length ?? 0;
      const others = inInbox.has(epic.key) ? `${epic.key} is new too` : `${n} new tickets share it`;
      return { placement: { type: 'group', epic: epic.key }, label: `Task under ${epic.issueType} ${epic.key} ${quote(epic.summary)}`, reason: `${epic.issueType} ${epic.key} has no initiative yet, and ${others}: it becomes one` };
    }
    if (t.level >= 1) return { placement: { type: 'initiative', parentId: null }, label: 'New initiative', reason: `It’s ${/^[aeiou]/i.test(t.issueType) ? 'an' : 'a'} ${t.issueType}` };
    return { placement: { type: 'task' }, label: 'Task on its own', reason: epic ? `${epic.issueType} ${epic.key} has no other new tickets and isn’t on an item` : 'Nothing above it is on an item' };
  }
}
