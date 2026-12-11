// Proposed tasks: what a chat or agent session suggests through the Workbench connector, waiting on the
// Assistant tab for you to add. A row either makes a new task (on its own or under an initiative) or adds
// to a task that already exists (a note and links), so new work lands next to what it belongs with.
// Nothing reaches your tasks until you press Add.

import { canHold, cleanDay, cleanNotes, cleanTitle, makeLink, parseJiraRef, type Item, type ItemStatus, type LinkDraft } from './items.ts';

export const MAX_ROWS = 30;
/** Applied and dismissed batches stay listed this long. */
export const KEEP_DAYS = 7;

export interface ProposalRow {
  id: string;
  title: string;
  notes: string;
  due: string | null;
  /** New task: the initiative it goes under, or null at the top. */
  parentId: string | null;
  /** Instead of a new task: the existing task or initiative this adds to. */
  addToId: string | null;
  links: LinkDraft[];
  /** Why, in a line: shown under the row. */
  reason: string;
}

export interface Proposal {
  id: string;
  /** The chat or session that proposed it; null for a day plan, which has none. */
  sessionId: string | null;
  sessionTitle: string;
  summary: string;
  createdAt: string;
  status: 'open' | 'applied' | 'dismissed';
  /** "Added 3 tasks, added to 1." */
  result: string | null;
  closedAt: string | null;
  rows: ProposalRow[];
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** One proposed row from the model, checked against your items. Returns the row or why it was refused. */
export function proposalRow(raw: unknown, items: readonly Item[], id: string): ProposalRow | string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const title = cleanTitle(r.title);
  if (!title) return 'every task needs a title';
  const byId = (v: unknown) => (typeof v === 'string' && v ? items.find((i) => i.id === v) : undefined);
  let parentId: string | null = null;
  let addToId: string | null = null;
  if (r.addToId !== undefined && r.addToId !== null && r.addToId !== '') {
    const target = byId(r.addToId);
    if (!target) return `“${title}”: addToId ${String(r.addToId)} isn’t one of my items (use find_items)`;
    addToId = target.id;
  } else if (r.parentId !== undefined && r.parentId !== null && r.parentId !== '') {
    const parent = byId(r.parentId);
    if (!parent) return `“${title}”: parentId ${String(r.parentId)} isn’t one of my items (use find_items)`;
    if (!canHold(parent.kind, 'task')) return `“${title}”: parentId must be an initiative or thread; “${parent.title}” is a ${parent.kind}${parent.kind === 'task' ? ' (use addToId to add to it)' : ''}`;
    parentId = parent.id;
  }
  const links: LinkDraft[] = [];
  for (const k of Array.isArray(r.jira) ? r.jira : []) {
    const ref = typeof k === 'string' ? parseJiraRef(k) : null;
    if (ref) links.push({ type: 'jira', key: ref.key, url: ref.url });
  }
  for (const u of Array.isArray(r.urls) ? r.urls : []) {
    if (makeLink({ type: 'url', url: u }, 'x')) links.push({ type: 'url', url: u as string });
  }
  return {
    id,
    title,
    notes: cleanNotes(str(r.notes, 5000)),
    due: cleanDay(r.due),
    parentId,
    addToId,
    links: links.slice(0, 10),
    reason: str(r.reason, 300).replace(/\s+/g, ' ').trim(),
  };
}

/** Drops applied and dismissed batches after a week, and keeps at most 50. */
export function pruneProposals(list: readonly Proposal[], now: Date): Proposal[] {
  const cutoff = now.getTime() - KEEP_DAYS * 86_400_000;
  return list.filter((p) => p.status === 'open' || Date.parse(p.closedAt ?? p.createdAt) >= cutoff).slice(-50);
}

// ---------- finding items ----------

export interface ItemDigest {
  id: string;
  kind: Item['kind'];
  title: string;
  status: ItemStatus;
  due: string | null;
  parent: { id: string; title: string } | null;
  jira: string[];
  notes: string;
}

const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+(?:-\d+)?/g) ?? [];
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'for', 'in', 'on', 'with', 'is', 'it', 'my', 'this', 'that', 'at', 'by', 'be']);

/**
 * Your items that match `query`, best first: each query word found in the title counts most, then in
 * Jira keys, the parent's title and the notes. An empty query lists them all in your order.
 */
export function findItems(items: readonly Item[], query: string, opts: { status?: 'open' | 'all'; limit?: number } = {}): ItemDigest[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const pool = items.filter((i) => opts.status === 'all' || i.status === 'open');
  const q = [...new Set(words(query).filter((w) => !STOP.has(w)))];
  const scored = pool.map((item, order) => {
    if (q.length === 0) return { item, order, score: 1 };
    const title = new Set(words(item.title));
    const keys = new Set(item.links.flatMap((l) => (l.type === 'jira' ? words(l.key) : [])));
    const parent = new Set(words(byId.get(item.parentId ?? '')?.title ?? ''));
    const notes = new Set(words(item.notes.slice(0, 5000)));
    let score = 0;
    for (const w of q) score += title.has(w) ? 3 : keys.has(w) ? 3 : parent.has(w) ? 1 : notes.has(w) ? 1 : 0;
    return { item, order, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, Math.min(200, Math.max(1, opts.limit ?? 40)))
    .map(({ item }) => {
      const parent = item.parentId ? byId.get(item.parentId) : undefined;
      return {
        id: item.id,
        kind: item.kind,
        title: item.title,
        status: item.status,
        due: item.due,
        parent: parent ? { id: parent.id, title: parent.title } : null,
        jira: item.links.flatMap((l) => (l.type === 'jira' ? [l.key] : [])),
        notes: item.notes.length > 200 ? `${item.notes.slice(0, 200)}…` : item.notes,
      };
    });
}

/** The note added to an existing item when a row adds to it. */
export function addedNote(row: Pick<ProposalRow, 'title' | 'notes'>, from: string, day: string): string {
  return [`${day}, from ${from}: ${row.title}`, row.notes].filter((s) => s.trim()).join('\n');
}
