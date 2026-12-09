import { randomUUID } from 'node:crypto';
import {
  cleanDetails,
  cleanPage,
  cleanTitle,
  moveOpenItem,
  normalizeItems,
  type WorkItem,
  type WorkItemDraft,
  type WorkItemPatch,
} from '../../shared/workItems.ts';
import { syncRows, type Db } from './db.ts';

export class WorkItemError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Workshop items, in the work_items table. Calls `onChange` with the list after every change. */
export class WorkItemStore {
  private readonly db: Db;
  private readonly onChange: (items: WorkItem[]) => void;
  private readonly now: () => Date;
  private items: WorkItem[];

  private constructor(db: Db, items: WorkItem[], onChange: (items: WorkItem[]) => void, now: () => Date) {
    this.db = db;
    this.items = items;
    this.onChange = onChange;
    this.now = now;
  }

  static async load(db: Db, onChange: (items: WorkItem[]) => void, now: () => Date = () => new Date()): Promise<WorkItemStore> {
    const rows = db.all<{ id: string; title: string; details: string; page: string | null; status: string; created_at: string; updated_at: string; done_at: string | null }>(
      'SELECT * FROM work_items ORDER BY position',
    );
    const raw = rows.map((r) => ({ id: r.id, title: r.title, details: r.details, page: r.page, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at, doneAt: r.done_at }));
    return new WorkItemStore(db, normalizeItems(raw), onChange, now);
  }

  list(): WorkItem[] {
    return this.items;
  }

  /** New items go to the bottom of the open list. */
  async add(draft: Partial<WorkItemDraft>): Promise<WorkItem> {
    const title = cleanTitle(draft.title);
    if (!title) {
      throw new WorkItemError(400, 'A work item needs a title.');
    }
    const at = this.now().toISOString();
    const item: WorkItem = {
      id: randomUUID(),
      title,
      details: cleanDetails(draft.details),
      page: cleanPage(draft.page),
      status: 'open',
      createdAt: at,
      updatedAt: at,
      doneAt: null,
    };
    const open = this.items.filter((i) => i.status === 'open');
    const done = this.items.filter((i) => i.status === 'done');
    await this.save([...open, item, ...done]);
    return item;
  }

  async update(id: string, patch: WorkItemPatch): Promise<WorkItem> {
    const item = this.find(id);
    const next: WorkItem = { ...item, updatedAt: this.now().toISOString() };
    if (patch.title !== undefined) {
      next.title = cleanTitle(patch.title);
      if (!next.title) {
        throw new WorkItemError(400, 'A work item needs a title.');
      }
    }
    if (patch.details !== undefined) {
      next.details = cleanDetails(patch.details);
    }
    if (patch.status !== undefined) {
      if (patch.status !== 'open' && patch.status !== 'done') {
        throw new WorkItemError(400, 'Status must be open or done.');
      }
      if (patch.status !== item.status) {
        next.status = patch.status;
        next.doneAt = patch.status === 'done' ? next.updatedAt : null;
      }
    }
    let items = this.items.map((i) => (i.id === id ? next : i));
    // Reopened items go to the bottom of the open list.
    if (item.status === 'done' && next.status === 'open') {
      items = [...items.filter((i) => i.status === 'open' && i.id !== id), next, ...items.filter((i) => i.status === 'done')];
    }
    await this.save(items);
    return next;
  }

  async move(id: string, delta: number): Promise<void> {
    if (this.find(id).status !== 'open') {
      throw new WorkItemError(400, 'Only open items can be moved.');
    }
    await this.save(moveOpenItem(this.items, id, delta));
  }

  async remove(id: string): Promise<void> {
    this.find(id);
    await this.save(this.items.filter((i) => i.id !== id));
  }

  private find(id: string): WorkItem {
    const item = this.items.find((i) => i.id === id);
    if (!item) {
      throw new WorkItemError(404, 'No such work item.');
    }
    return item;
  }

  private async save(items: WorkItem[]): Promise<void> {
    const db = this.db;
    const values = (i: WorkItem) => [i.title, i.details, i.page, i.status, i.createdAt, i.updatedAt, i.doneAt] as const;
    db.tx(() =>
      syncRows(this.items, items, {
        insert: (i, pos) => db.run('INSERT INTO work_items (id, position, title, details, page, status, created_at, updated_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', i.id, pos, ...values(i)),
        update: (i, _before, pos) => db.run('UPDATE work_items SET position = ?, title = ?, details = ?, page = ?, status = ?, created_at = ?, updated_at = ?, done_at = ? WHERE id = ?', pos, ...values(i), i.id),
        position: (id, pos) => db.run('UPDATE work_items SET position = ? WHERE id = ?', pos, id),
        remove: (id) => db.run('DELETE FROM work_items WHERE id = ?', id),
      }),
    );
    this.items = items;
    this.onChange(items);
  }
}
