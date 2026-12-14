// How linked Jira tickets move initiatives and tasks. Pure: the server runs it after every Jira sync.
//
// - An open item closes ("closed by Jira") when every ticket it links is known and Done. A thread's or
//   initiative's tickets are its work items' (tasks under it with a ticket), so it closes with its last one.
// - An item Jira closed reopens as soon as any of its tickets isn't Done (one came back, or you linked an
//   open one), with a flag.
// - An item you marked done reopens, with a flag, only when one of its tickets moves from Done back to
//   not Done. Items you dropped stay dropped.
// - An item whose title follows a ticket takes the ticket's new summary.
// Tickets Jira can't find don't count either way.

import type { JiraTicket } from './jira.ts';
import { jiraKeyOf } from './artifacts.ts';
import { workItemsOf, type Item } from './items.ts';

const HISTORY_MAX = 100;

function jiraKeys(item: Item): string[] {
  return item.links.flatMap((l) => (l.type === 'jira' ? [l.key] : []));
}

export interface SyncResult {
  items: Item[];
  changed: boolean;
}

export function syncItems(items: readonly Item[], tickets: Readonly<Record<string, JiraTicket>>, previous: Readonly<Record<string, JiraTicket>>, now: Date): SyncResult {
  const at = now.toISOString();
  let changed = false;
  const out = items.map((item) => {
    // A thread or initiative goes by its work items' tickets too: it's done when they all are.
    const keys = item.kind === 'thread' || item.kind === 'initiative' ? [...new Set([...jiraKeys(item), ...workItemsOf(items, item.id).flatMap(jiraKeys)])] : jiraKeys(item);
    if (keys.length === 0) return item;
    const known = keys.map((k) => tickets[k]).filter((t): t is JiraTicket => t !== undefined && !t.missing);
    const log: string[] = [];
    let next: Item = item;
    const edit = (patch: Partial<Item>) => {
      next = { ...next, ...patch, updatedAt: at };
    };

    const source = item.titleSource ? tickets[item.titleSource] : undefined;
    if (source && !source.missing && source.summary && source.summary !== item.title) {
      edit({ title: source.summary });
      log.push(`Title updated from ${source.key}`);
    }

    if (known.length > 0) {
      const allKnown = known.length === keys.length;
      const allDone = allKnown && known.every((t) => t.category === 'done');
      const open = known.filter((t) => t.category !== 'done');
      const cameBack = open.filter((t) => previous[t.key]?.category === 'done');

      // A draft work item still waiting for its ticket is work not done yet.
      const drafting = (item.kind === 'thread' || item.kind === 'initiative') && workItemsOf(items, item.id).some((w) => w.status === 'open' && !jiraKeys(w).length);
      if (item.status === 'open' && allDone && !drafting) {
        const text = keys.length === 1 ? `Closed by Jira: ${keys[0]} is done` : `Closed by Jira: all ${keys.length} tickets are done`;
        edit({ status: 'done', closedBy: 'jira', doneAt: at });
        log.push(text);
      } else if (item.status !== 'open' && open.length > 0 && (item.closedBy === 'jira' || (item.status === 'done' && cameBack.length > 0))) {
        const t = cameBack[0] ?? open[0]!;
        const text = cameBack.length > 0 ? `Reopened: ${t.key} moved from Done to ${t.status}` : `Reopened: ${t.key} is ${t.status} in Jira`;
        edit({ status: 'open', closedBy: null, doneAt: null, flag: { at, text } });
        log.push(text);
      }
    }

    if (next === item) return item;
    changed = true;
    return { ...next, history: [...item.history, ...log.map((text) => ({ at, text }))].slice(-HISTORY_MAX) };
  });
  return { items: out, changed };
}

/** Jira tickets that items' artifacts point at (a pasted ticket link): fetched to name them, not linked. */
export function artifactKeys(items: readonly Item[]): Set<string> {
  return new Set(items.flatMap((i) => i.artifacts.flatMap((a) => (a.url && jiraKeyOf(a.url) ? [jiraKeyOf(a.url)!] : []))));
}

/** Jira keys linked from any item. */
export function linkedKeys(items: readonly Item[]): Set<string> {
  return new Set(items.flatMap(jiraKeys));
}

/** Tickets assigned to you and not done that no item links and you haven't dismissed, newest first. */
export function inboxKeys(tickets: Readonly<Record<string, JiraTicket>>, items: readonly Item[], dismissed: ReadonlySet<string>): string[] {
  const linked = linkedKeys(items);
  return Object.values(tickets)
    .filter((t) => t.mine && !t.missing && t.category !== 'done' && !linked.has(t.key) && !dismissed.has(t.key))
    .sort((a, b) => b.updated.localeCompare(a.updated))
    .map((t) => t.key);
}
