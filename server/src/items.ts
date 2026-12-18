import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  notReadyWhy,
  cleanDay,
  cleanNotes,
  cleanTitle,
  isAncestor,
  localDay,
  makeLink,
  MAX_LINKS,
  moveAmongSiblings,
  placeBeside,
  normalizeItems,
  sameTarget,
  type HistoryEntry,
  type Item,
  type ItemDraft,
  type ItemLink,
  type ItemPatch,
  cleanImportance,
  cleanStage,
  cleanReached,
  workItemsOf,
  lifecycleOf,
  canHold,
  descendantsOf,
  deriveKinds,
  isFileKind,
  ITEM_KINDS,
  type ItemKind,
  cleanSetup,
  defaultSetup,
  ownTickets,
  parseJiraRef,
} from '../../shared/items.ts';
import { withStableId } from '../../shared/projectFiles.ts';
import { ARTIFACTS_DIR, artifactRecord, titleFromUrl } from '../../shared/artifacts.ts';
import { editTaskList, TaskListError, TASKS_FILE, type TaskEdit } from '../../shared/taskList.ts';
import { ProjectTree, TRASH } from './projectTree.ts';
import type { GreenItem } from '../../shared/lights.ts';
import { syncRows, type Db } from './db.ts';

export class ItemError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const HISTORY_MAX = 100;

interface ItemRow {
  id: string;
  kind: string;
  title: string;
  notes: string;
  status: string;
  parent_id: string | null;
  due: string | null;
  closed_by: string | null;
  importance: number | null;
  pinned_first: number;
  stage: string;
  work_item: number;
  created_at: string;
  updated_at: string;
  done_at: string | null;
  title_source: string | null;
  flag_at: string | null;
  flag_text: string | null;
  history: string;
}

interface LinkRow {
  id: string;
  item_id: string;
  type: string;
  jira_key: string | null;
  url: string | null;
  label: string | null;
  session_id: string | null;
}

function parseHistory(text: string): HistoryEntry[] {
  try {
    return JSON.parse(text) as HistoryEntry[];
  } catch {
    return [];
  }
}

interface MetaRow {
  id: string;
  history: string;
  flag_at: string | null;
  flag_text: string | null;
}

const KIND_NAME: Record<ItemKind, string> = { project: 'a project', initiative: 'an initiative', thread: 'a thread', task: 'a task' };

/**
 * Projects, initiatives and threads as folders in the projects folder (see ProjectTree), with their
 * history and flags in item_meta; tasks in the items and item_links tables. Calls `onChange` with the
 * whole list after every change, including ones made to the folder from outside.
 */
export class ItemStore {
  private items: Item[];
  private readonly db: Db;
  readonly tree: ProjectTree;
  private readonly onChange: (items: Item[]) => void;
  private readonly now: () => Date;

  private constructor(db: Db, tree: ProjectTree, items: Item[], onChange: (items: Item[]) => void, now: () => Date) {
    this.db = db;
    this.tree = tree;
    this.items = items;
    this.onChange = onChange;
    this.now = now;
  }

  /** The folder items as on disk now, with their history and flags from `meta`. */
  private static fromDisk(tree: ProjectTree, meta: Map<string, Pick<Item, 'history' | 'flag'>>): Item[] {
    return tree.load().map((i) => ({ ...i, history: meta.get(i.id)?.history ?? [], flag: meta.get(i.id)?.flag ?? null }));
  }

  static async load(db: Db, projectsDir: string, onChange: (items: Item[]) => void, now: () => Date = () => new Date()): Promise<ItemStore> {
    const tree = new ProjectTree(projectsDir);
    const meta = new Map(
      db.all<MetaRow>('SELECT * FROM item_meta').map((m) => [m.id, { history: parseHistory(m.history), flag: m.flag_at && m.flag_text ? { at: m.flag_at, text: m.flag_text } : null }]),
    );
    const files = ItemStore.fromDisk(tree, meta);
    const links = new Map<string, unknown[]>();
    for (const l of db.all<LinkRow>('SELECT * FROM item_links ORDER BY item_id, position')) {
      const link = l.type === 'jira' ? { id: l.id, type: 'jira', key: l.jira_key, url: l.url } : l.type === 'url' ? { id: l.id, type: 'url', url: l.url, label: l.label } : { id: l.id, type: 'session', sessionId: l.session_id };
      links.set(l.item_id, [...(links.get(l.item_id) ?? []), link]);
    }
    const raw = db.all<ItemRow>('SELECT * FROM items ORDER BY position').map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      notes: r.notes,
      status: r.status,
      parentId: r.parent_id,
      due: r.due,
      links: links.get(r.id) ?? [],
      closedBy: r.closed_by,
      importance: r.importance,
      pinnedFirst: r.pinned_first === 1,
      stage: r.stage,
      workItem: r.work_item === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      doneAt: r.done_at,
      history: parseHistory(r.history),
      titleSource: r.title_source,
      flag: r.flag_at && r.flag_text ? { at: r.flag_at, text: r.flag_text } : null,
    }));
    return new ItemStore(db, tree, normalizeItems([...files, ...raw]), onChange, now);
  }

  /** Watches the projects folder, so changes made outside Workbench come in. */
  /** Reloads on any change in the projects folder; `also` hears of every one (a file that isn't an item's, too). */
  watch(also?: () => void): void {
    this.tree.watch(() => {
      this.reload();
      also?.();
    });
  }

  close(): void {
    this.tree.unwatch();
  }

  /** Reads the projects folder again; publishes only if something changed. */
  reload(): boolean {
    const meta = new Map(this.items.filter((i) => isFileKind(i.kind)).map((i) => [i.id, { history: i.history, flag: i.flag }]));
    let files: Item[];
    try {
      files = ItemStore.fromDisk(this.tree, meta);
    } catch {
      return false;
    }
    const next = normalizeItems([...files, ...this.items.filter((i) => i.kind === 'task')]);
    const same = (a: readonly Item[], b: readonly Item[]) => JSON.stringify(a) === JSON.stringify(b);
    if (same(next, this.items)) return false;
    // Keep unchanged items the same objects, so only what changed is written.
    const before = new Map(this.items.map((i) => [i.id, i]));
    const merged = next.map((i) => {
      const old = before.get(i.id);
      return old && same([old], [i]) ? old : i;
    });
    this.writeDb(merged);
    this.items = merged;
    this.onChange(merged);
    return true;
  }

  list(): Item[] {
    return this.items;
  }

  get(id: string): Item {
    const item = this.items.find((i) => i.id === id);
    if (!item) throw new ItemError(404, 'No such item.');
    return item;
  }

  async add(draft: Partial<ItemDraft>): Promise<Item> {
    const title = cleanTitle(draft.title);
    if (!title) throw new ItemError(400, 'An item needs a title.');
    if (!ITEM_KINDS.includes(draft.kind as ItemKind)) throw new ItemError(400, 'Kind must be project, initiative, thread or task.');
    const parentId = draft.parentId ?? null;
    // A folder item's kind follows where it goes: a project at the top, else a thread (until it holds something).
    const kind: ItemKind = draft.kind === 'task' ? 'task' : parentId === null ? 'project' : 'thread';
    this.checkParent(null, kind, parentId);
    const at = this.now().toISOString();
    const item: Item = {
      id: randomUUID(),
      kind,
      title,
      notes: cleanNotes(draft.notes),
      status: 'open',
      parentId,
      due: kind === 'task' ? cleanDay(draft.due) : null,
      links: [],
      closedBy: null,
      importance: null,
      pinnedFirst: false,
      reached: null,
      setup: kind === 'project' ? defaultSetup() : null,
      stage: 'todo',
      workItem: kind === 'task' && draft.workItem === true,
      path: null,
      files: [],
      fileInfo: {},
      taskList: [],
      artifacts: [],
      createdAt: at,
      updatedAt: at,
      doneAt: null,
      history: [{ at, text: draft.titleSource ? `Added from Jira ${draft.titleSource}` : 'Created' }],
      titleSource: draft.titleSource ?? null,
      flag: null,
    };
    for (const l of draft.links ?? []) {
      const link = makeLink(l, randomUUID());
      if (link && !item.links.some((x) => sameTarget(x, link))) item.links.push(link);
    }
    await this.save([...this.items, item]);
    return this.get(item.id);
  }

  async update(id: string, patch: ItemPatch): Promise<Item> {
    const item = this.get(id);
    const at = this.now().toISOString();
    const next: Item = { ...item, updatedAt: at };
    const log: string[] = [];
    if (patch.title !== undefined) {
      next.title = cleanTitle(patch.title);
      if (!next.title) throw new ItemError(400, 'An item needs a title.');
      // Renamed by you: the title stops following Jira.
      if (next.title !== item.title) next.titleSource = null;
    }
    if (patch.notes !== undefined) next.notes = cleanNotes(patch.notes);
    if (patch.due !== undefined) {
      next.due = patch.due === null ? null : cleanDay(patch.due);
      if (patch.due !== null && next.due === null) throw new ItemError(400, 'Due must be a date, YYYY-MM-DD.');
    }
    if (next.kind !== 'task' && patch.due !== undefined && next.due !== null) throw new ItemError(400, 'Only a tracked task has a due date.');
    if (next.kind === 'project' && patch.importance !== undefined && patch.importance !== null) throw new ItemError(400, 'A project has no importance: its initiatives do.');
    if (patch.stage !== undefined && patch.stage !== item.stage) {
      const stage = cleanStage(patch.stage);
      if (!stage) throw new ItemError(400, 'Stage is todo, ready, doing or blocked.');
      if (next.kind !== 'task') throw new ItemError(400, 'Only a task has a stage.');
      if (stage === 'ready') {
        const why = notReadyWhy(this.items, { ...next, status: patch.status ?? next.status });
        if (why) throw new ItemError(400, why);
      }
      next.stage = stage;
      log.push(stage === 'ready' ? 'Marked ready to go' : `Moved to ${stage === 'todo' ? 'To do' : stage === 'doing' ? 'In progress' : 'Blocked'}`);
    }
    if (patch.pinnedFirst !== undefined) {
      if (patch.pinnedFirst && !isFileKind(next.kind)) throw new ItemError(400, 'Only a project, initiative or thread can be pinned.');
      next.pinnedFirst = patch.pinnedFirst === true;
    }
    if (patch.reached !== undefined && patch.reached !== item.reached) {
      const reached = cleanReached(patch.reached);
      if (!reached) throw new ItemError(400, 'Open exploration or execution.');
      if (next.kind !== 'thread' && next.kind !== 'initiative') throw new ItemError(400, 'Only a thread or initiative has stages to open.');
      const now = lifecycleOf(item);
      if (now === 'execution' || (now === 'exploration' && reached === 'exploration')) throw new ItemError(400, 'It’s already there.');
      next.reached = reached;
      log.push(reached === 'exploration' ? 'Opened exploration' : 'Opened work');
    }
    if (patch.setup !== undefined) {
      if (next.kind !== 'project') throw new ItemError(400, 'Only a project has a setup.');
      next.setup = cleanSetup(patch.setup);
      log.push('Changed its setup');
    }
    if (patch.importance !== undefined) {
      next.importance = cleanImportance(patch.importance);
      if (patch.importance !== null && next.importance === null) throw new ItemError(400, 'Importance is 1, 2, 3 or null.');
    }
    // Between folder kinds there's nothing to change: that follows from where it sits and what it holds.
    if (patch.kind !== undefined && patch.kind !== item.kind && !(isFileKind(patch.kind) && isFileKind(item.kind))) {
      if (!ITEM_KINDS.includes(patch.kind)) throw new ItemError(400, 'Kind must be project, initiative, thread or task.');
      if (this.items.some((i) => i.parentId === id && !canHold(patch.kind!, i.kind))) {
        throw new ItemError(400, `Move or remove what’s under it before making it ${KIND_NAME[patch.kind]}.`);
      }
      next.kind = isFileKind(patch.kind) ? ((patch.parentId ?? item.parentId) === null ? 'project' : 'thread') : patch.kind;
      if (patch.kind !== 'task') next.due = null;
      if (!isFileKind(patch.kind)) next.pinnedFirst = false;
      next.stage = 'todo';
      log.push(`Made ${KIND_NAME[patch.kind]}`);
    }
    if (patch.parentId !== undefined) next.parentId = patch.parentId;
    if (next.parentId !== item.parentId || next.kind !== item.kind) this.checkParent(id, next.kind, next.parentId);
    if (patch.status !== undefined && patch.status !== item.status) {
      if (patch.status !== 'open' && patch.status !== 'done' && patch.status !== 'dropped') throw new ItemError(400, 'Status must be open, done or dropped.');
      next.status = patch.status;
      next.doneAt = patch.status === 'open' ? null : at;
      next.closedBy = patch.status === 'open' ? null : 'you';
      next.flag = null;
      log.push(patch.status === 'open' ? 'Reopened by you' : patch.status === 'done' ? 'Marked done' : 'Dropped');
    }
    next.history = [...item.history, ...log.map((text) => ({ at, text }))].slice(-HISTORY_MAX);
    await this.save(this.items.map((i) => (i.id === id ? next : i)));
    return this.get(id);
  }

  /** You've seen the flag. */
  async clearFlag(id: string): Promise<Item> {
    const item = this.get(id);
    const next: Item = { ...item, flag: null };
    await this.save(this.items.map((i) => (i.id === id ? next : i)));
    return next;
  }

  /** Applies a whole-list change worked out elsewhere (the Jira sync). */
  async replace(fn: (items: Item[]) => { items: Item[]; changed: boolean }): Promise<boolean> {
    const r = fn(this.items);
    if (r.changed) await this.save(r.items);
    return r.changed;
  }

  /** Puts a folder item (or a task) just before or after another of the same sort, moving it under that one's parent if need be. */
  async place(id: string, besideId: string, after: boolean): Promise<void> {
    const item = this.get(id);
    const beside = this.get(besideId);
    if (item.id === beside.id) return;
    if (isFileKind(beside.kind) !== isFileKind(item.kind) || beside.kind === 'project' || item.kind === 'project') {
      throw new ItemError(400, `Place ${KIND_NAME[item.kind]} beside an initiative or thread inside a project.`);
    }
    if (isAncestor(this.items, id, besideId)) throw new ItemError(400, 'An item can’t go under itself.');
    let next = placeBeside(this.items, id, besideId, after);
    if (beside.parentId !== item.parentId) {
      this.checkParent(id, item.kind, beside.parentId);
      const at = this.now().toISOString();
      next = next.map((i) => (i.id === id ? { ...i, updatedAt: at } : i));
    }
    await this.save(next);
  }

  /** One change to a folder item's tasks.md (made if it isn't there): the item as it then reads. */
  /** Records an artifact published from a project's, thread's or initiative's chat in its folder's artifacts/ (once per link). */
  recordArtifact(id: string, found: { title: string; url: string }): void {
    const item = this.get(id);
    if (item.kind === 'task' || !item.path) return;
    const home = this.tree.abs(item.path);
    const dir = path.join(home, ARTIFACTS_DIR);
    const records = existsSync(dir)
      ? readdirSync(dir)
          .filter((n) => /\.md$/i.test(n))
          .map((n) => ({ file: `${ARTIFACTS_DIR}/${n}`, text: readFileSync(path.join(dir, n), 'utf8') }))
      : [];
    const write = artifactRecord(records, found);
    if (!write) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(home, write.file), write.text);
    this.reload();
  }

  /** Removes one of a project's, thread's or initiative's artifacts: its record goes to the projects folder's .trash. */
  removeArtifact(id: string, file: string): Item {
    const item = this.get(id);
    if (!item.path || !item.artifacts.some((a) => a.file === file) || !/^artifacts\/[^/\\]+\.md$/i.test(file)) throw new ItemError(404, 'No such artifact.');
    const trash = path.join(this.tree.root, TRASH);
    mkdirSync(trash, { recursive: true });
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    renameSync(path.join(this.tree.abs(item.path), file), path.join(trash, `${stamp}-${path.basename(file)}`));
    this.reload();
    return this.get(id);
  }

  editTaskList(id: string, edit: TaskEdit): Item {
    const item = this.get(id);
    if (!isFileKind(item.kind) || !item.path) throw new ItemError(400, 'Only a project, initiative or thread has a task list.');
    const file = path.join(this.tree.abs(item.path), TASKS_FILE);
    const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
    let after: string;
    try {
      after = editTaskList(before, edit);
    } catch (err) {
      if (err instanceof TaskListError) throw new ItemError(409, err.message);
      throw err;
    }
    writeFileSync(file, after);
    this.reload();
    return this.get(id);
  }

  async move(id: string, delta: number): Promise<void> {
    this.get(id);
    await this.save(moveAmongSiblings(this.items, id, delta));
  }

  /**
   * Deletes an item. A task's children can't exist; a project's, initiative's or thread's folder goes to
   * the projects folder's .trash with everything in it, and the tasks under it move up to the nearest
   * initiative that stays (or the top level).
   */
  async remove(id: string): Promise<void> {
    const item = this.get(id);
    if (!isFileKind(item.kind)) {
      await this.save(this.items.filter((i) => i.id !== id).map((i) => (i.parentId === id ? { ...i, parentId: item.parentId } : i)));
      return;
    }
    const gone = new Set([id, ...descendantsOf(this.items, id).filter((i) => isFileKind(i.kind)).map((i) => i.id)]);
    // The tasks go to the nearest initiative above that stays, else the top level.
    let home: Item | undefined = item.parentId ? this.items.find((i) => i.id === item.parentId) : undefined;
    while (home && !canHold(home.kind, 'task')) home = home.parentId ? this.items.find((i) => i.id === home!.parentId) : undefined;
    await this.save(this.items.filter((i) => !gone.has(i.id)).map((i) => (i.parentId && gone.has(i.parentId) ? { ...i, parentId: home?.id ?? null } : i)));
  }

  async addLink(id: string, raw: unknown): Promise<Item> {
    const item = this.get(id);
    const link = makeLink(raw, randomUUID());
    if (!link) throw new ItemError(400, 'That isn’t a Jira key, a Jira or web link, or a session.');
    // A web link on a project, thread or initiative is one of its artifacts: a record in its artifacts/.
    if (link.type === 'url' && item.kind !== 'task' && item.path) {
      if (item.artifacts.some((a) => a.url === link.url)) throw new ItemError(409, 'Already there.');
      // Named as you named it, else from its address.
      const named = raw && typeof raw === 'object' && typeof (raw as { label?: unknown }).label === 'string' && (raw as { label: string }).label.trim() !== '';
      this.recordArtifact(id, { title: named ? link.label : titleFromUrl(link.url), url: link.url });
      return this.get(id);
    }
    // A Jira ticket on a thread or initiative is one of its work items: a task under it, holding the ticket.
    if (link.type === 'jira' && (item.kind === 'thread' || item.kind === 'initiative')) return this.addWork(id, link);
    if (item.links.some((l) => sameTarget(l, link))) throw new ItemError(409, 'Already linked.');
    if (item.links.length >= MAX_LINKS) throw new ItemError(400, `At most ${MAX_LINKS} links.`);
    const at = this.now().toISOString();
    const label = link.type === 'jira' ? link.key : link.type === 'url' ? link.label : 'an agent session';
    const next: Item = { ...item, links: [...item.links, link], updatedAt: at, history: [...item.history, { at, text: `Linked ${label}` }].slice(-HISTORY_MAX) };
    await this.save(this.items.map((i) => (i.id === id ? next : i)));
    return next;
  }

  /** A thread's or initiative's work items: the tasks under it that carry a Jira ticket. */
  workOf(id: string): Item[] {
    return workItemsOf(this.items, id);
  }

  /**
   * A work item for a ticket under a thread or initiative, named after the ticket (Jira sync fills in its
   * summary). Its parent's Work opens, as it now has work. Returns the parent.
   */
  private async addWork(id: string, link: Extract<ItemLink, { type: 'jira' }>): Promise<Item> {
    if (this.workOf(id).some((w) => w.links.some((l) => l.type === 'jira' && l.key === link.key))) throw new ItemError(409, `${link.key} is already one of its work items.`);
    await this.add({ kind: 'task', title: link.key, titleSource: link.key, parentId: id, links: [{ type: 'jira', key: link.key, url: link.url }] });
    await this.openWork(id);
    return this.get(id);
  }

  /**
   * The work defined from a thread's or initiative's empty Work: one work item, made ready to go at once
   * (entering it is enough to get going). In a Jira project it needs its ticket (key or link), and its
   * title follows the ticket unless one is given; in a project that tracks its own work it needs a title.
   * Its parent's Work opens. Returns the work item.
   */
  async defineWork(id: string, input: { title?: unknown; brief?: unknown; ticket?: unknown }): Promise<Item> {
    const on = this.get(id);
    if (on.kind !== 'thread' && on.kind !== 'initiative') throw new ItemError(400, 'Work is defined on a thread or initiative.');
    if (on.status !== 'open') throw new ItemError(400, `“${on.title}” is closed.`);
    const own = ownTickets(this.items, on);
    const title = cleanTitle(input.title);
    const text = typeof input.ticket === 'string' ? input.ticket.trim() : '';
    const ref = own ? null : text ? parseJiraRef(text) : null;
    if (!own && !ref) throw new ItemError(400, text ? 'That isn’t a Jira key (SNAP-123) or a Jira link.' : 'It needs its Jira ticket: a key (SNAP-123) or a link.');
    if (own && !title) throw new ItemError(400, 'Say what the work is.');
    if (ref && this.workOf(id).some((w) => w.links.some((l) => l.type === 'jira' && l.key === ref.key))) throw new ItemError(409, `${ref.key} is already one of its work items.`);
    const w = await this.add({
      kind: 'task',
      title: title || ref!.key,
      titleSource: title ? null : ref!.key,
      notes: cleanNotes(input.brief),
      parentId: id,
      workItem: true,
      links: ref ? [{ type: 'jira', key: ref.key, url: ref.url }] : [],
    });
    await this.openWork(id);
    return this.update(w.id, { stage: 'ready' });
  }

  /** Its Work stage opened: it has a ticket now. */
  private async openWork(id: string): Promise<void> {
    const item = this.get(id);
    if (item.reached === 'execution') return;
    const at = this.now().toISOString();
    const next: Item = { ...item, reached: 'execution', updatedAt: at };
    await this.save(this.items.map((i) => (i.id === id ? next : i)));
  }

  /**
   * Tickets linked straight on a thread or initiative (from before work items) become its work items.
   * Run once when Workbench starts; true if anything moved.
   */
  async ticketsToWork(): Promise<boolean> {
    let moved = false;
    for (const item of this.items.filter((i) => (i.kind === 'thread' || i.kind === 'initiative') && i.links.some((l) => l.type === 'jira'))) {
      for (const l of item.links) {
        if (l.type !== 'jira') continue;
        if (!this.workOf(item.id).some((w) => w.links.some((x) => x.type === 'jira' && x.key === l.key))) {
          await this.add({ kind: 'task', title: l.key, titleSource: l.key, parentId: item.id, links: [{ type: 'jira', key: l.key, url: l.url }] });
        }
        const cur = this.get(item.id);
        await this.save(this.items.map((i) => (i.id === item.id ? { ...cur, links: cur.links.filter((x) => x.id !== l.id) } : i)));
        moved = true;
      }
      await this.openWork(item.id);
    }
    return moved;
  }

  async removeLink(id: string, linkId: string): Promise<Item> {
    const item = this.get(id);
    const link = item.links.find((l) => l.id === linkId);
    if (!link) throw new ItemError(404, 'No such link.');
    const at = this.now().toISOString();
    const label = link.type === 'jira' ? link.key : link.type === 'url' ? link.label : 'an agent session';
    const next: Item = { ...item, links: item.links.filter((l) => l.id !== linkId), updatedAt: at, history: [...item.history, { at, text: `Unlinked ${label}` }].slice(-HISTORY_MAX) };
    await this.save(this.items.map((i) => (i.id === id ? next : i)));
    return next;
  }

  /** The parent must be able to hold the kind (see canHold), and not be the item itself or under it. */
  private checkParent(id: string | null, kind: ItemKind, parentId: string | null): void {
    const parent = parentId === null ? null : this.items.find((i) => i.id === parentId);
    if (parent === undefined) throw new ItemError(400, 'No such parent.');
    if (!canHold(parent?.kind ?? null, kind)) {
      throw new ItemError(400, parent ? `${cap(KIND_NAME[parent.kind])} can’t hold ${KIND_NAME[kind]}.` : `${cap(KIND_NAME[kind])} can’t be at the top level.`);
    }
    if (id !== null && parentId !== null && isAncestor(this.items, id, parentId)) throw new ItemError(400, 'An item can’t go under itself.');
  }

  /**
   * Several changes as one: if `fn` throws, none of them is kept. `fn` may only await this store (see
   * Db.txAsync).
   */
  async batch<T>(fn: () => Promise<T>): Promise<T> {
    const before = this.items;
    try {
      return await this.db.txAsync(fn);
    } catch (err) {
      if (this.items !== before) {
        // The database rolled back; put the folders back too.
        this.items = this.tree.write(this.items, before);
        this.onChange(this.items);
      }
      throw err;
    }
  }

  private async save(items: Item[]): Promise<void> {
    // Folder items' links get ids that stay the same when their file is read back.
    // Kinds follow the structure: a thread given something to hold is an initiative now, and back.
    const canonical = deriveKinds(items).map((i) => {
      if (!isFileKind(i.kind)) return i;
      const links = i.links.map(withStableId);
      return links.some((l, n) => l !== i.links[n]) ? { ...i, links } : i;
    });
    const placed = this.tree.write(this.items, canonical);
    this.writeDb(placed);
    this.items = placed;
    this.onChange(placed);
  }

  /** Tasks to items and item_links, folder items' history and flags to item_meta. */
  private writeDb(items: Item[]): void {
    const db = this.db;
    const tasks = (list: readonly Item[]) => list.filter((i) => i.kind === 'task');
    const values = (i: Item): [string, string, string, string, string | null, string | null, string | null, number | null, number, string, number, string, string, string | null, string | null, string | null, string | null, string] => [
      i.kind, i.title, i.notes, i.status, i.parentId, i.due, i.closedBy, i.importance, i.pinnedFirst ? 1 : 0, i.stage, i.workItem ? 1 : 0, i.createdAt, i.updatedAt, i.doneAt, i.titleSource, i.flag?.at ?? null, i.flag?.text ?? null, JSON.stringify(i.history),
    ];
    const writeLinks = (item: Item) => {
      db.run('DELETE FROM item_links WHERE item_id = ?', item.id);
      item.links.forEach((l: ItemLink, n) => {
        db.run(
          'INSERT INTO item_links (id, item_id, position, type, jira_key, url, label, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          l.id, item.id, n, l.type,
          l.type === 'jira' ? l.key : null,
          l.type === 'session' ? null : l.url,
          l.type === 'url' ? l.label : null,
          l.type === 'session' ? l.sessionId : null,
        );
      });
    };
    const before = new Map(this.items.map((i) => [i.id, i]));
    db.tx(() => {
      syncRows(tasks(this.items), tasks(items), {
        insert: (item, pos) => {
          db.run(
            `INSERT INTO items (id, position, kind, title, notes, status, parent_id, due, closed_by, importance, pinned_first, stage, work_item, created_at, updated_at, done_at, title_source, flag_at, flag_text, history)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            item.id, pos, ...values(item),
          );
          writeLinks(item);
        },
        update: (item, prev, pos) => {
          db.run(
            `UPDATE items SET position = ?, kind = ?, title = ?, notes = ?, status = ?, parent_id = ?, due = ?, closed_by = ?, importance = ?, pinned_first = ?, stage = ?, work_item = ?, created_at = ?, updated_at = ?,
             done_at = ?, title_source = ?, flag_at = ?, flag_text = ?, history = ? WHERE id = ?`,
            pos, ...values(item), item.id,
          );
          if (item.links !== prev.links) writeLinks(item);
        },
        position: (id, pos) => db.run('UPDATE items SET position = ? WHERE id = ?', pos, id),
        remove: (id) => db.run('DELETE FROM items WHERE id = ?', id),
      });
      const kept = new Set<string>();
      for (const i of items) {
        if (!isFileKind(i.kind)) continue;
        kept.add(i.id);
        const old = before.get(i.id);
        if (old && isFileKind(old.kind) && old.history === i.history && old.flag === i.flag) continue;
        db.run(
          'INSERT INTO item_meta (id, history, flag_at, flag_text) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET history = excluded.history, flag_at = excluded.flag_at, flag_text = excluded.flag_text',
          i.id, JSON.stringify(i.history), i.flag?.at ?? null, i.flag?.text ?? null,
        );
      }
      for (const i of this.items) if (isFileKind(i.kind) && !kept.has(i.id)) db.run('DELETE FROM item_meta WHERE id = ?', i.id);
    });
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The Tasks light: green for open tasks due today or overdue. Keyed by due day, so a new date lights again. */
export function tasksGreen(items: readonly Item[], now: Date): GreenItem[] {
  const today = localDay(now);
  return items
    .filter((i) => i.kind === 'task' && i.status === 'open' && i.due !== null && i.due <= today)
    .map((i) => ({ key: `${i.id}@${i.due}`, text: i.due === today ? `${i.title} is due today` : `${i.title} is overdue` }));
}

/** Green for each flagged task, or flagged project, initiative or thread, keyed by the flag, so a new flag lights again. */
export function flagsGreen(items: readonly Item[], kind: 'initiative' | 'task'): GreenItem[] {
  return items.filter((i) => (kind === 'task' ? i.kind === 'task' : i.kind !== 'task') && i.flag).map((i) => ({ key: `flag:${i.id}@${i.flag!.at}`, text: `${i.title}: ${i.flag!.text}` }));
}
