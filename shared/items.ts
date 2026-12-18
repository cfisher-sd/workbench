// Projects, initiatives, threads and tasks: one kind of item. Projects, initiatives and threads are
// folders under the projects folder (see shared/projectFiles.ts), and which one a folder is follows from
// where it sits and what it holds (see deriveKinds): a top-level folder is a project; a folder holding
// others is an initiative; one holding none is a thread (a piece of work moving from concept through
// exploration to execution). Tasks are rows in SQLite, under any of them. All of them link to Jira
// tickets, agent sessions and URLs the same way.

import type { Artifact } from './artifacts.ts';
import type { TaskLine } from './taskList.ts';

export const TITLE_MAX = 300;
export const NOTES_MAX = 50_000;
export const MAX_LINKS = 50;
/** Done and dropped tasks stay listed this long. */
export const DONE_WINDOW_DAYS = 14;

export type ItemKind = 'project' | 'initiative' | 'thread' | 'task';
export const ITEM_KINDS: readonly ItemKind[] = ['project', 'initiative', 'thread', 'task'];

/** Kept as a folder of files, not a database row. */
export function isFileKind(kind: ItemKind): boolean {
  return kind !== 'task';
}

/**
 * What may sit directly under what; null is the top level. Any folder item holds folders and tasks (a
 * thread that's given one becomes an initiative); at the top, only projects and tasks.
 */
const HOLDS: Record<ItemKind | 'top', readonly ItemKind[]> = {
  top: ['project', 'task'],
  project: ['initiative', 'thread', 'task'],
  initiative: ['initiative', 'thread', 'task'],
  thread: ['initiative', 'thread', 'task'],
  task: [],
};

/**
 * Each folder item's kind from where it sits and what it holds: at the top a project; holding another
 * folder item an initiative; else a thread. Items whose kind is already right are kept as they are.
 */
export function deriveKinds(items: readonly Item[]): Item[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const holders = new Set(items.filter((i) => isFileKind(i.kind) && i.parentId).map((i) => i.parentId!));
  return items.map((i) => {
    if (!isFileKind(i.kind)) return i;
    const parent = i.parentId ? byId.get(i.parentId) : undefined;
    const kind: ItemKind = !parent || !isFileKind(parent.kind) ? 'project' : holders.has(i.id) ? 'initiative' : 'thread';
    return kind === i.kind ? i : { ...i, kind };
  });
}

export function canHold(parent: ItemKind | null, child: ItemKind): boolean {
  return HOLDS[parent ?? 'top'].includes(child);
}

/** Where a thread stands: an idea, being explored (chats, notes, files), or being executed (Jira tickets). */
export type Lifecycle = 'concept' | 'exploration' | 'execution';
export const LIFECYCLES: readonly { stage: Lifecycle; title: string }[] = [
  { stage: 'concept', title: 'Concept' },
  { stage: 'exploration', title: 'Documentation' },
  { stage: 'execution', title: 'Work' },
];

/** How far you've opened a thread or initiative: Work opens execution; exploration (shown as Documentation) is reached by having docs. */
export type Reached = 'exploration' | 'execution';
export function cleanReached(v: unknown): Reached | null {
  return v === 'exploration' || v === 'execution' ? v : null;
}

/**
 * A thread's stage: as far as you've opened it (Explore, then Work), or further if it already has what a
 * later stage holds: execution once a Jira ticket is linked, exploration once there's a chat or session,
 * an artifact, or any other file in its folder. Its description is its concept, so it doesn't count.
 */
export function lifecycleOf(item: Pick<Item, 'links' | 'files'> & { reached?: Reached | null; artifacts?: readonly unknown[] }): Lifecycle {
  if (item.reached === 'execution' || item.links.some((l) => l.type === 'jira')) return 'execution';
  if (item.reached === 'exploration' || item.links.some((l) => l.type === 'session') || item.files.length > 0 || (item.artifacts?.length ?? 0) > 0) return 'exploration';
  return 'concept';
}

/** Whether what sits under this item tracks its own work, not Jira tickets: its project says `tickets: none`. */
export function ownTickets(items: readonly Item[], item: Item | undefined): boolean {
  return !!item && projectOf(items, item)?.setup?.tickets === 'none';
}

/**
 * A thread's or initiative's work items: the tasks directly under it that carry a Jira ticket, or, in a
 * project that tracks its own work, every tracked task under it.
 */
export function workItemsOf(items: readonly Item[], id: string): Item[] {
  const own = ownTickets(items, items.find((i) => i.id === id));
  return items.filter((i) => i.parentId === id && i.kind === 'task' && (own || i.workItem || i.links.some((l) => l.type === 'jira')));
}

/**
 * A work item drafted without its Jira ticket yet, in a project whose work items are tickets: written (by
 * a chat, say), waiting for Create ticket. It can't be ready until it has one.
 */
export function isDraft(items: readonly Item[], item: Item): boolean {
  return item.kind === 'task' && !item.links.some((l) => l.type === 'jira') && !ownTickets(items, item);
}

/** Why a work item can't be marked ready, or null if it can. */
export function notReadyWhy(items: readonly Item[], item: Item): string | null {
  if (!isWorkItem(items, item)) return 'Only a work item can be ready.';
  if (item.status !== 'open') return 'Reopen it first.';
  if (isDraft(items, item)) return 'Create its Jira ticket first.';
  return null;
}

/** A work item: a task with a Jira ticket (or any task, where the project tracks its own) under a thread or initiative. */
export function isWorkItem(items: readonly Item[], item: Item): boolean {
  if (item.kind !== 'task') return false;
  const parent = items.find((i) => i.id === item.parentId);
  if (parent?.kind !== 'thread' && parent?.kind !== 'initiative') return false;
  return item.workItem || item.links.some((l) => l.type === 'jira') || ownTickets(items, parent);
}

/** What a thread or initiative shows as its stage: an initiative with no work of its own yet is a parent. */
export type ItemStage = Lifecycle | 'parent';
export const STAGE_TITLES: Readonly<Record<ItemStage, string>> = { parent: 'Parent', concept: 'Concept', exploration: 'Documentation', execution: 'Work' };

/**
 * A thread's or initiative's stage. An initiative is a thread that holds others: it has its own stage
 * once it has work of its own (the same rules as a thread's), and until then it's a parent, not a concept.
 */
export function stageOf(item: Pick<Item, 'kind' | 'links' | 'files'> & { reached?: Reached | null; artifacts?: readonly unknown[] }): ItemStage {
  const own = lifecycleOf(item);
  return item.kind === 'initiative' && own === 'concept' ? 'parent' : own;
}
export type ItemStatus = 'open' | 'done' | 'dropped';
/**
 * Where an open task stands. Done is its status, not a stage. `ready` is a work item you've said is set
 * up and ready to go: the work queue may start its agent (see shared/queue.ts).
 */
export type TaskStage = 'todo' | 'ready' | 'doing' | 'blocked';
export const TASK_STAGES: readonly TaskStage[] = ['todo', 'ready', 'doing', 'blocked'];

export type ItemLink =
  | { id: string; type: 'jira'; key: string; url: string | null }
  | { id: string; type: 'session'; sessionId: string }
  | { id: string; type: 'url'; url: string; label: string };

export type LinkDraft = { type: 'jira'; key: string; url?: string | null } | { type: 'session'; sessionId: string } | { type: 'url'; url: string; label?: string };

/** What Exploration shows for one of a thread's files. */
export interface FileInfo {
  /** A markdown file's first heading; null for anything else, or one without. */
  title: string | null;
  /** When it last changed. */
  at: string;
}

export interface HistoryEntry {
  at: string;
  text: string;
}

export interface Item {
  id: string;
  kind: ItemKind;
  title: string;
  notes: string;
  status: ItemStatus;
  /** The initiative this sits under, or null at the top. */
  parentId: string | null;
  /** A tracked task's due day, YYYY-MM-DD; always null for a folder item. */
  due: string | null;
  links: ItemLink[];
  /** Who closed it: you, or Jira when all its tickets were done. */
  closedBy: 'you' | 'jira' | null;
  /** An initiative's importance: 1 low, 2 medium, 3 high; null not set (counts as medium). */
  importance: Importance | null;
  /** An initiative pinned to the front of Initiatives, ahead of the most recent. */
  pinnedFirst: boolean;
  /** A thread's or initiative's stage as far as you've opened it (see lifecycleOf); null for concept. */
  reached: Reached | null;
  /** An open task's stage; kept while it's done, so reopening puts it back. */
  stage: TaskStage;
  /**
   * A tracked task made as a work item (by a chat's add_work_item, or drafted on Work), so it's one even
   * before it has a Jira ticket; false for anything else.
   */
  workItem: boolean;
  /** A project's, initiative's or thread's folder, relative to the projects folder; null for a task. */
  path: string | null;
  /** The other files in a thread's folder, relative to it: notes, plans, whatever exploring produced. */
  files: string[];
  /** A project's, initiative's or thread's simple tasks: the checkbox lines of its folder's tasks.md. */
  taskList: TaskLine[];
  /** A thread's files' titles (a markdown file's first heading) and when each last changed, by path. */
  fileInfo: Record<string, FileInfo>;
  /** A thread's or initiative's artifacts: the records in its folder's artifacts/ (see shared/artifacts.ts). */
  artifacts: Artifact[];
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  /** What happened to it, newest last, capped. */
  history: HistoryEntry[];
  /** The Jira ticket whose summary is its title, until you rename it. */
  titleSource: string | null;
  /** Something you should notice, like a reopen from Jira, until you acknowledge it. */
  flag: HistoryEntry | null;
  /** A project's setup: how its work is tracked and where its agents work; null for anything else. */
  setup: ProjectSetup | null;
}

/**
 * How a project's work is done, kept in its `about.md`. `tickets`: its work items are Jira tickets, or
 * its own (`none`: a title and notes, done when you say). Where its agents work is its environments, in
 * `environments.md` beside it (shared/projectEnvs.ts).
 */
export interface ProjectSetup {
  tickets: 'jira' | 'none';
  /**
   * Its icon, shown in place of the box: an image file at the top of its folder (`icon: icon.png` in its
   * about.md), set by uploading one on its page. Left out for none.
   */
  icon?: string;
}

/** The image types a project's icon may be, by extension. */
export const ICON_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};
/** The biggest icon image accepted. */
export const ICON_MAX = 2 * 1024 * 1024;

/** An icon file name: a plain file name (no folders, not hidden) with an image extension; null if it isn't one. */
export function cleanIcon(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const name = v.trim();
  if (name.length > 100 || !/^[\w][\w .-]*$/.test(name)) return null;
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return name.includes('.') && ICON_TYPES[ext] ? name : null;
}

export function defaultSetup(): ProjectSetup {
  return { tickets: 'jira' };
}

export function cleanSetup(v: unknown): ProjectSetup {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const icon = cleanIcon(r.icon);
  return { tickets: r.tickets === 'none' ? 'none' : 'jira', ...(icon ? { icon } : {}) };
}

/** The project an item sits in (itself, for a project); null if it's in none. */
export function projectOf(items: readonly Item[], item: Item): Item | null {
  let at: Item | undefined = item;
  for (let i = 0; at && i < 50; i++) {
    if (at.kind === 'project') return at;
    at = at.parentId ? items.find((x) => x.id === at!.parentId) : undefined;
  }
  return null;
}

export interface ItemDraft {
  kind: ItemKind;
  title: string;
  /** Title follows this Jira ticket's summary until renamed. */
  titleSource?: string | null;
  notes?: string;
  parentId?: string | null;
  due?: string | null;
  links?: LinkDraft[];
  /** A tracked task made as a work item, ticket or not. */
  workItem?: boolean;
}

export type ItemPatch = Partial<Pick<Item, 'kind' | 'title' | 'notes' | 'status' | 'parentId' | 'due' | 'importance' | 'pinnedFirst' | 'reached' | 'stage' | 'setup'>>;

export type Importance = 1 | 2 | 3;

export function cleanImportance(v: unknown): Importance | null {
  return v === 1 || v === 2 || v === 3 ? v : null;
}

// ---------- cleaning ----------

export function cleanTitle(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) : '';
}

export function cleanNotes(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+$/, '').slice(0, NOTES_MAX) : '';
}

/** A real calendar date as YYYY-MM-DD, or null. */
export function cleanDay(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split('-').map(Number);
  const date = new Date(y!, m! - 1, d!);
  return date.getFullYear() === y && date.getMonth() === m! - 1 && date.getDate() === d ? v : null;
}

const JIRA_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{1,7})\b/;

/** "SNAP-123", "snap-123" or a Jira URL → { key, url }. */
export function parseJiraRef(text: string): { key: string; url: string | null } | null {
  const t = text.trim();
  const url = /^https?:\/\//i.test(t) ? t : null;
  const match = (url ? t : t.toUpperCase()).match(JIRA_KEY);
  return match ? { key: match[1]!, url } : null;
}

function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/** A link draft made whole with `id`, or null when it isn't a valid link. */
export function makeLink(raw: unknown, id: string): ItemLink | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.type === 'jira' && typeof r.key === 'string') {
    const ref = parseJiraRef(r.key);
    if (!ref) return null;
    return { id, type: 'jira', key: ref.key, url: isHttpUrl(r.url) ? r.url : ref.url };
  }
  if (r.type === 'session' && typeof r.sessionId === 'string' && r.sessionId.trim()) {
    return { id, type: 'session', sessionId: r.sessionId.trim().slice(0, 100) };
  }
  if (r.type === 'url' && isHttpUrl(r.url)) {
    const label = cleanTitle(r.label) || new URL(r.url).host;
    return { id, type: 'url', url: r.url, label };
  }
  return null;
}

/** Two links point at the same thing. */
export function sameTarget(a: ItemLink | LinkDraft, b: ItemLink | LinkDraft): boolean {
  if (a.type === 'jira' && b.type === 'jira') return a.key.toUpperCase() === b.key.toUpperCase();
  if (a.type === 'session' && b.type === 'session') return a.sessionId === b.sessionId;
  if (a.type === 'url' && b.type === 'url') return a.url === b.url;
  return false;
}

export function normalizeItem(raw: unknown): Item | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const title = cleanTitle(r.title);
  if (typeof r.id !== 'string' || !r.id || !title || typeof r.createdAt !== 'string') return null;
  const status: ItemStatus = r.status === 'done' || r.status === 'dropped' ? r.status : 'open';
  const links: ItemLink[] = [];
  if (Array.isArray(r.links)) {
    for (const l of r.links) {
      const id = typeof (l as { id?: unknown })?.id === 'string' ? (l as { id: string }).id : '';
      const link = id ? makeLink(l, id) : null;
      if (link && !links.some((x) => sameTarget(x, link))) links.push(link);
    }
  }
  const history = Array.isArray(r.history)
    ? r.history.filter((h): h is HistoryEntry => typeof h?.at === 'string' && typeof h?.text === 'string').slice(-100)
    : [];
  return {
    id: r.id,
    kind: ITEM_KINDS.includes(r.kind as ItemKind) ? (r.kind as ItemKind) : 'task',
    title,
    notes: cleanNotes(r.notes),
    status,
    parentId: typeof r.parentId === 'string' && r.parentId ? r.parentId : null,
    due: cleanDay(r.due),
    links: links.slice(0, MAX_LINKS),
    closedBy: status === 'open' ? null : r.closedBy === 'jira' ? 'jira' : 'you',
    importance: cleanImportance(r.importance),
    pinnedFirst: r.pinnedFirst === true,
    reached: r.kind !== 'task' && r.kind !== 'project' ? cleanReached(r.reached) : null,
    setup: r.kind === 'project' ? cleanSetup(r.setup) : null,
    stage: cleanStage(r.stage) ?? 'todo',
    workItem: r.kind === 'task' && r.workItem === true,
    path: r.kind !== 'task' && typeof r.path === 'string' ? r.path : null,
    files: r.kind === 'thread' && Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string') : [],
    fileInfo: r.kind === 'thread' && r.fileInfo && typeof r.fileInfo === 'object' ? (r.fileInfo as Record<string, FileInfo>) : {},
    taskList: r.kind !== 'task' && Array.isArray(r.taskList) ? r.taskList.filter((t): t is TaskLine => !!t && typeof t === 'object' && typeof (t as TaskLine).text === 'string') : [],
    artifacts: r.kind !== 'task' && Array.isArray(r.artifacts) ? r.artifacts.filter((a): a is Artifact => !!a && typeof a === 'object' && typeof (a as Artifact).file === 'string') : [],
    createdAt: r.createdAt,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : r.createdAt,
    doneAt: status !== 'open' && typeof r.doneAt === 'string' ? r.doneAt : null,
    history,
    titleSource: typeof r.titleSource === 'string' && parseJiraRef(r.titleSource) ? r.titleSource : null,
    flag: typeof (r.flag as HistoryEntry | null)?.at === 'string' && typeof (r.flag as HistoryEntry | null)?.text === 'string' ? (r.flag as HistoryEntry) : null,
  };
}

/** Saved items made whole: broken and repeated ones dropped, and parents that can't hold them cleared. */
export function normalizeItems(raw: unknown): Item[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Item[] = [];
  for (const r of raw) {
    const item = normalizeItem(r);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  const byId = new Map(out.map((i) => [i.id, i]));
  for (const item of out) {
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    if (item.parentId && (!parent || !canHold(parent.kind, item.kind) || isAncestor(out, item.id, item.parentId))) {
      item.parentId = null;
    }
  }
  return deriveKinds(out);
}

// ---------- the tree ----------

/** The item's children, in your order. */
export function childrenOf(items: readonly Item[], parentId: string | null): Item[] {
  return items.filter((i) => i.parentId === parentId);
}

/** Whether `ancestorId` is `id` itself or above it. Guards against loops. */
export function isAncestor(items: readonly Item[], ancestorId: string, id: string): boolean {
  const byId = new Map(items.map((i) => [i.id, i]));
  let cur: string | null = id;
  for (let depth = 0; cur && depth < 100; depth++) {
    if (cur === ancestorId) return true;
    cur = byId.get(cur)?.parentId ?? null;
  }
  return false;
}

/**
 * Folder items in the order their folders sit on disk: by folder name, as the projects folder is read
 * (plain string order), so it stays put as they change. Anything without a folder goes last, by title.
 */
export function byFolder(a: Item, b: Item): number {
  const name = (i: Item) => (i.path === null ? null : i.path.slice(i.path.lastIndexOf('/') + 1));
  const x = name(a);
  const y = name(b);
  if (x === null || y === null) return x === y ? (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) : x === null ? 1 : -1;
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Whether `item` can be moved into `target`: the target holds that kind, isn't the item or anything
 * under it, and isn't already its parent.
 */
export function canMoveInto(items: readonly Item[], item: Item, target: Item): boolean {
  if (target.id === item.id || target.id === item.parentId || !canHold(target.kind, item.kind)) return false;
  return !descendantsOf(items, item.id).some((d) => d.id === target.id);
}

/** Everything under an item, any depth. */
export function descendantsOf(items: readonly Item[], id: string): Item[] {
  const out: Item[] = [];
  const walk = (pid: string) => {
    for (const c of childrenOf(items, pid)) {
      out.push(c);
      walk(c.id);
    }
  };
  walk(id);
  return out;
}

/** Tasks under an initiative, any depth: how many are done, out of those not dropped. */
export function progress(items: readonly Item[], id: string): { done: number; total: number } {
  const tasks = descendantsOf(items, id).filter((i) => i.kind === 'task' && i.status !== 'dropped');
  return { done: tasks.filter((t) => t.status === 'done').length, total: tasks.length };
}

export function cleanStage(v: unknown): TaskStage | null {
  return v === 'todo' || v === 'ready' || v === 'doing' || v === 'blocked' ? v : null;
}

/** An initiative board's columns, in order. */
export type BoardColumn = Exclude<TaskStage, 'ready'> | 'done';
export const BOARD_COLUMNS: readonly { column: BoardColumn; title: string }[] = [
  { column: 'todo', title: 'To do' },
  { column: 'doing', title: 'In progress' },
  { column: 'blocked', title: 'Blocked' },
  { column: 'done', title: 'Done' },
];

/** The column a task sits in; null for a dropped one, which the board leaves out. */
export function boardColumn(t: Item): BoardColumn | null {
  if (t.status === 'dropped') return null;
  return t.status === 'done' ? 'done' : t.stage === 'ready' ? 'todo' : t.stage;
}

/** The change that moves a task into a column: Done marks it done, any other reopens it at that stage. */
export function moveToColumn(t: Item, column: BoardColumn): ItemPatch | null {
  if (boardColumn(t) === column) return null;
  return column === 'done' ? { status: 'done' } : t.status === 'open' ? { stage: column } : { status: 'open', stage: column };
}

/** When anything in an item last changed: it, or anything under it at any depth. */
export function lastActivity(items: readonly Item[], id: string): string {
  const self = items.find((i) => i.id === id);
  return [self, ...descendantsOf(items, id)].reduce((at, i) => (i && i.updatedAt > at ? i.updatedAt : at), '');
}

/** Initiatives in the order Initiatives shows them: pinned first, then the most recently active. */
export function initiativeOrder(items: readonly Item[], list: readonly Item[]): Item[] {
  const at = new Map(list.map((i) => [i.id, lastActivity(items, i.id)]));
  return [...list].sort((a, b) => Number(b.pinnedFirst) - Number(a.pinnedFirst) || at.get(b.id)!.localeCompare(at.get(a.id)!));
}

/** "Shop revamp › Checkout": the initiatives above an item, top first. */
export function pathOf(items: readonly Item[], id: string): Item[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: Item[] = [];
  let cur = byId.get(id)?.parentId ?? null;
  for (let depth = 0; cur && depth < 100; depth++) {
    const p = byId.get(cur);
    if (!p) break;
    out.unshift(p);
    cur = p.parentId;
  }
  return out;
}

/** Moves `id` up (negative) or down (positive) among its siblings, keeping everything else in place. */
/**
 * Puts an item just before or after another, under the other's parent: the list's order among siblings
 * is the order they're kept in (a folder item's `order:`).
 */
export function placeBeside(items: readonly Item[], id: string, besideId: string, after: boolean): Item[] {
  const item = items.find((i) => i.id === id);
  const beside = items.find((i) => i.id === besideId);
  if (!item || !beside || item === beside) return [...items];
  const out = items.filter((i) => i.id !== id);
  out.splice(out.indexOf(beside) + (after ? 1 : 0), 0, item.parentId === beside.parentId ? item : { ...item, parentId: beside.parentId });
  return out;
}

export function moveAmongSiblings(items: readonly Item[], id: string, delta: number): Item[] {
  const item = items.find((i) => i.id === id);
  if (!item) return [...items];
  const siblings = items.filter((i) => i.parentId === item.parentId && i.kind === item.kind && i.status === item.status);
  const from = siblings.indexOf(item);
  const to = Math.max(0, Math.min(siblings.length - 1, from + delta));
  if (to === from) return [...items];
  const target = siblings[to]!;
  const out = items.filter((i) => i.id !== id);
  const at = out.indexOf(target);
  out.splice(delta > 0 ? at + 1 : at, 0, item);
  return out;
}

// ---------- the Tasks view ----------

/** Today's local date as YYYY-MM-DD. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface TaskSections {
  due: Task[];
  upcoming: Task[];
  nodate: Task[];
  done: Task[];
  /** Open tasks under an initiative that the Tasks view leaves to Initiatives. */
  elsewhere: number;
}
type Task = Item;

/**
 * Open tasks by when: due today or overdue (soonest first), upcoming (soonest first), no date (your
 * order); then tasks done or dropped in the last 14 days, newest first.
 */
export function taskSections(items: readonly Item[], now: Date): TaskSections {
  const today = localDay(now);
  const tasks = items.filter((i) => i.kind === 'task');
  // Tasks under an initiative live on Initiatives; they show here only when due now or flagged.
  const shown = (t: Item) => t.parentId === null || t.flag !== null || (t.due !== null && t.due <= today);
  const allOpen = tasks.filter((t) => t.status === 'open');
  const open = allOpen.filter(shown);
  const byDue = (a: Item, b: Item) => (a.due ?? '').localeCompare(b.due ?? '');
  const cutoff = now.getTime() - DONE_WINDOW_DAYS * 86_400_000;
  return {
    due: open.filter((t) => t.due !== null && t.due <= today).sort(byDue),
    upcoming: open.filter((t) => t.due !== null && t.due > today).sort(byDue),
    nodate: open.filter((t) => t.due === null),
    elsewhere: allOpen.length - open.length,
    done: tasks
      .filter((t) => t.parentId === null && t.status !== 'open' && t.doneAt !== null && Date.parse(t.doneAt) >= cutoff)
      .sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')),
  };
}

/** "overdue 3 days", "today", "tomorrow", "Thu Dec 11". */
export function dueLabel(due: string, now: Date): string {
  const [y, m, d] = due.split('-').map(Number);
  const day = new Date(y!, m! - 1, d!);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  if (diff < 0) return `overdue ${-diff} day${diff === -1 ? '' : 's'}`;
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  return day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
