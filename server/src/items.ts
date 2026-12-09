import { randomUUID } from 'node:crypto';
import path from 'node:path';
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
  type Item,
  type ItemDraft,
  type ItemPatch,
} from '../../shared/items.ts';
import type { GreenItem } from '../../shared/lights.ts';
import { readJson, writeJson } from './store.ts';

export class ItemError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const HISTORY_MAX = 100;

/** items.json: initiatives and tasks. Calls `onChange` with the list after every change. */
export class ItemStore {
  private items: Item[];
  private readonly file: string;
  private readonly onChange: (items: Item[]) => void;
  private readonly now: () => Date;

  private constructor(file: string, items: Item[], onChange: (items: Item[]) => void, now: () => Date) {
    this.file = file;
    this.items = items;
    this.onChange = onChange;
    this.now = now;
  }

  static async load(dataDir: string, onChange: (items: Item[]) => void, now: () => Date = () => new Date()): Promise<ItemStore> {
    const file = path.join(dataDir, 'items.json');
    const raw = (await readJson(file)) as { items?: unknown } | undefined;
    return new ItemStore(file, normalizeItems(raw?.items), onChange, now);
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

  private async save(items: Item[]): Promise<void> {
    await writeJson(this.file, { items });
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
