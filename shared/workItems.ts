// Workshop: work items for improving Workbench itself. Kept in work-items.json, in the order you set.
// Starting work on one arrives with the Agents tab (phase 4).

export const TITLE_MAX = 300;
export const DETAILS_MAX = 20_000;

export type WorkItemStatus = 'open' | 'done';

export interface WorkItem {
  id: string;
  title: string;
  details: string;
  /** Where you were when you added it, e.g. "Settings → Lights", or null. */
  page: string | null;
  status: WorkItemStatus;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
}

export interface WorkItemDraft {
  title: string;
  details?: string;
  page?: string | null;
}

export type WorkItemPatch = Partial<Pick<WorkItem, 'title' | 'details' | 'status'>>;

/** One line, trimmed and capped; empty when it isn't text. */
export function cleanTitle(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) : '';
}

/** Kept as typed, apart from trailing space; capped. */
export function cleanDetails(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+$/, '').slice(0, DETAILS_MAX) : '';
}

export function cleanPage(value: unknown): string | null {
  const page = cleanTitle(value).slice(0, 100);
  return page || null;
}

/** A saved item made whole, or null when it can't be. */
export function normalizeItem(raw: unknown): WorkItem | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const title = cleanTitle(r.title);
  if (typeof r.id !== 'string' || !r.id || !title || typeof r.createdAt !== 'string') {
    return null;
  }
  const status: WorkItemStatus = r.status === 'done' ? 'done' : 'open';
  return {
    id: r.id,
    title,
    details: cleanDetails(r.details),
    page: cleanPage(r.page),
    status,
    createdAt: r.createdAt,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : r.createdAt,
    doneAt: status === 'done' && typeof r.doneAt === 'string' ? r.doneAt : null,
  };
}

export function normalizeItems(raw: unknown): WorkItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: WorkItem[] = [];
  for (const r of raw) {
    const item = normalizeItem(r);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** Open items in your order; done items after them, most recently done first. */
export function splitItems(items: readonly WorkItem[]): { open: WorkItem[]; done: WorkItem[] } {
  return {
    open: items.filter((i) => i.status === 'open'),
    done: items.filter((i) => i.status === 'done').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')),
  };
}

/** Moves the open item `id` up (negative) or down (positive) among the open items, clamped. */
export function moveOpenItem(items: readonly WorkItem[], id: string, delta: number): WorkItem[] {
  const { open, done } = splitItems(items);
  const from = open.findIndex((i) => i.id === id);
  if (from === -1) {
    return [...items];
  }
  const [item] = open.splice(from, 1);
  open.splice(Math.max(0, Math.min(open.length, from + delta)), 0, item!);
  return [...open, ...done];
}
