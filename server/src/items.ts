import { randomUUID } from 'node:crypto';
import {
  cleanDay,
  cleanNotes,
  cleanTitle,
  isAncestor,
  localDay,
  makeLink,
  MAX_LINKS,
  moveAmongSiblings,
  normalizeItems,
  sameTarget,
  type HistoryEntry,
  type Item,
  type ItemDraft,
  type ItemLink,
  type ItemPatch,
  cleanImportance,
  cleanStage,
} from '../../shared/items.ts';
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
  pinned: number;
  importance: number | null;
  pinned_first: number;
  stage: string;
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

/** Initiatives and tasks, in the items and item_links tables. Calls `onChange` with the list after every change. */
export class ItemStore {
  private items: Item[];
  private readonly db: Db;
  private readonly onChange: (items: Item[]) => void;
  private readonly now: () => Date;

  private constructor(db: Db, items: Item[], onChange: (items: Item[]) => void, now: () => Date) {
    this.db = db;
    this.items = items;
    this.onChange = onChange;
    this.now = now;
  }

  static async load(db: Db, onChange: (items: Item[]) => void, now: () => Date = () => new Date()): Promise<ItemStore> {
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
      pinned: r.pinned === 1,
      importance: r.importance,
      pinnedFirst: r.pinned_first === 1,
      stage: r.stage,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      doneAt: r.done_at,
      history: parseHistory(r.history),
      titleSource: r.title_source,
      flag: r.flag_at && r.flag_text ? { at: r.flag_at, text: r.flag_text } : null,
    }));
    return new ItemStore(db, normalizeItems(raw), onChange, now);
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
    if (draft.kind !== 'initiative' && draft.kind !== 'task') throw new ItemError(400, 'Kind must be initiative or task.');
    const parentId = draft.parentId ?? null;
    if (parentId !== null) this.checkParent(null, parentId);
    const at = this.now().toISOString();
    const item: Item = {
      id: randomUUID(),
      kind: draft.kind,
      title,
      notes: cleanNotes(draft.notes),
      status: 'open',
      parentId,
      due: cleanDay(draft.due),
      links: [],
      closedBy: null,
      pinned: false,
      importance: null,
      pinnedFirst: false,
      stage: 'todo',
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
    return item;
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
    if (patch.pinned !== undefined) next.pinned = patch.pinned === true;
    if (patch.stage !== undefined && patch.stage !== item.stage) {
      const stage = cleanStage(patch.stage);
      if (!stage) throw new ItemError(400, 'Stage is todo, doing or blocked.');
      if (next.kind !== 'task') throw new ItemError(400, 'Only a task has a stage.');
      next.stage = stage;
      log.push(`Moved to ${stage === 'todo' ? 'To do' : stage === 'doing' ? 'In progress' : 'Blocked'}`);
    }
    if (patch.pinnedFirst !== undefined) {
      if (patch.pinnedFirst && next.kind !== 'initiative') throw new ItemError(400, 'Only an initiative can be pinned.');
      next.pinnedFirst = patch.pinnedFirst === true;
    }
    if (patch.importance !== undefined) {
      next.importance = cleanImportance(patch.importance);
      if (patch.importance !== null && next.importance === null) throw new ItemError(400, 'Importance is 1, 2, 3 or null.');
    }
    if (patch.kind !== undefined && patch.kind !== item.kind) {
      if (patch.kind !== 'initiative' && patch.kind !== 'task') throw new ItemError(400, 'Kind must be initiative or task.');
      if (patch.kind === 'task' && this.items.some((i) => i.parentId === id)) {
        throw new ItemError(400, 'Move or remove this initiative’s items before making it a task.');
      }
      next.kind = patch.kind;
      log.push(patch.kind === 'initiative' ? 'Made an initiative' : 'Made a task');
    }
    if (patch.parentId !== undefined && patch.parentId !== item.parentId) {
      if (patch.parentId !== null) this.checkParent(id, patch.parentId);
      next.parentId = patch.parentId;
    }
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
    return next;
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

  async move(id: string, delta: number): Promise<void> {
    this.get(id);
    await this.save(moveAmongSiblings(this.items, id, delta));
  }

  /** Deletes an item. Its children move up to its own parent, so nothing is lost. */
  async remove(id: string): Promise<void> {
    const item = this.get(id);
    await this.save(this.items.filter((i) => i.id !== id).map((i) => (i.parentId === id ? { ...i, parentId: item.parentId } : i)));
  }

  async addLink(id: string, raw: unknown): Promise<Item> {
    const item = this.get(id);
    const link = makeLink(raw, randomUUID());
    if (!link) throw new ItemError(400, 'That isn’t a Jira key, a Jira or web link, or a session.');
    if (item.links.some((l) => sameTarget(l, link))) throw new ItemError(409, 'Already linked.');
    if (item.links.length >= MAX_LINKS) throw new ItemError(400, `At most ${MAX_LINKS} links.`);
    const at = this.now().toISOString();
    const label = link.type === 'jira' ? link.key : link.type === 'url' ? link.label : 'an agent session';
    const next: Item = { ...item, links: [...item.links, link], updatedAt: at, history: [...item.history, { at, text: `Linked ${label}` }].slice(-HISTORY_MAX) };
    await this.save(this.items.map((i) => (i.id === id ? next : i)));
    return next;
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

  /** The parent must be an initiative, and not the item itself or anything under it. */
  private checkParent(id: string | null, parentId: string): void {
    const parent = this.items.find((i) => i.id === parentId);
    if (!parent) throw new ItemError(400, 'No such parent.');
    if (parent.kind !== 'initiative') throw new ItemError(400, 'Only an initiative can hold other items.');
    if (id !== null && isAncestor(this.items, id, parentId)) throw new ItemError(400, 'An item can’t go under itself.');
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
        this.items = before;
        this.onChange(before);
      }
      throw err;
    }
  }

  private async save(items: Item[]): Promise<void> {
    const db = this.db;
    const values = (i: Item): [string, string, string, string, string | null, string | null, string | null, number, number | null, number, string, string, string, string | null, string | null, string | null, string | null, string] => [
      i.kind, i.title, i.notes, i.status, i.parentId, i.due, i.closedBy, i.pinned ? 1 : 0, i.importance, i.pinnedFirst ? 1 : 0, i.stage, i.createdAt, i.updatedAt, i.doneAt, i.titleSource, i.flag?.at ?? null, i.flag?.text ?? null, JSON.stringify(i.history),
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
    db.tx(() =>
      syncRows(this.items, items, {
        insert: (item, pos) => {
          db.run(
            `INSERT INTO items (id, position, kind, title, notes, status, parent_id, due, closed_by, pinned, importance, pinned_first, stage, created_at, updated_at, done_at, title_source, flag_at, flag_text, history)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            item.id, pos, ...values(item),
          );
          writeLinks(item);
        },
        update: (item, before, pos) => {
          db.run(
            `UPDATE items SET position = ?, kind = ?, title = ?, notes = ?, status = ?, parent_id = ?, due = ?, closed_by = ?, pinned = ?, importance = ?, pinned_first = ?, stage = ?, created_at = ?, updated_at = ?,
             done_at = ?, title_source = ?, flag_at = ?, flag_text = ?, history = ? WHERE id = ?`,
            pos, ...values(item), item.id,
          );
          if (item.links !== before.links) writeLinks(item);
        },
        position: (id, pos) => db.run('UPDATE items SET position = ? WHERE id = ?', pos, id),
        remove: (id) => db.run('DELETE FROM items WHERE id = ?', id),
      }),
    );
    this.items = items;
    this.onChange(items);
  }
}

/** The Tasks light: green for open tasks due today or overdue. Keyed by due day, so a new date lights again. */
export function tasksGreen(items: readonly Item[], now: Date): GreenItem[] {
  const today = localDay(now);
  return items
    .filter((i) => i.kind === 'task' && i.status === 'open' && i.due !== null && i.due <= today)
    .map((i) => ({ key: `${i.id}@${i.due}`, text: i.due === today ? `${i.title} is due today` : `${i.title} is overdue` }));
}

/** Green for each flagged item of a kind, keyed by the flag, so a new flag lights again. */
export function flagsGreen(items: readonly Item[], kind: 'initiative' | 'task'): GreenItem[] {
  return items.filter((i) => i.kind === kind && i.flag).map((i) => ({ key: `flag:${i.id}@${i.flag!.at}`, text: `${i.title}: ${i.flag!.text}` }));
}
