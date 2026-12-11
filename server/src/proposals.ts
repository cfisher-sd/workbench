// Proposed tasks from chats and sessions, kept until you add or dismiss them (see shared/proposals.ts).
// Adding makes the new tasks, linked to the session that proposed them, and adds notes and links to the
// existing items rows point at.

import { randomUUID } from 'node:crypto';
import { addedNote, MAX_ROWS, proposalRow, pruneProposals, type Proposal, type ProposalRow } from '../../shared/proposals.ts';
import { canHold } from '../../shared/items.ts';
import type { Db } from './db.ts';
import type { ItemStore } from './items.ts';

const DOC = 'proposals';

export class ProposalError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class ProposalService {
  private list: Proposal[] = [];
  private readonly deps: { db: Db; items: ItemStore; onChange: (list: Proposal[]) => void; now?: () => Date };

  constructor(deps: ProposalService['deps']) {
    this.deps = deps;
    const doc = deps.db.getDoc(DOC) as { proposals?: unknown } | null;
    this.list = Array.isArray(doc?.proposals) ? (doc.proposals as Proposal[]) : [];
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  get(): Proposal[] {
    return this.list;
  }

  /**
   * From the connector, or a day plan (`from.id` null). Refuses the whole batch when a row is wrong, saying
   * why, so Claude can fix it; with `lenient` (nothing to answer back to) wrong rows are dropped instead.
   */
  async propose(from: { id: string | null; title: string }, summary: string, tasks: unknown[], opts: { lenient?: boolean } = {}): Promise<Proposal> {
    if (tasks.length === 0) throw new ProposalError(400, 'Propose at least one task.');
    if (tasks.length > MAX_ROWS) throw new ProposalError(400, `At most ${MAX_ROWS} tasks in one batch.`);
    const items = this.deps.items.list();
    const rows: ProposalRow[] = [];
    const problems: string[] = [];
    for (const t of tasks) {
      const r = proposalRow(t, items, randomUUID());
      if (typeof r === 'string') problems.push(r);
      else rows.push(r);
    }
    if (problems.length && !opts.lenient) throw new ProposalError(400, `Nothing proposed: ${problems.join('; ')}.`);
    if (rows.length === 0) throw new ProposalError(400, 'No task could be proposed.');
    const p: Proposal = {
      id: randomUUID(),
      sessionId: from.id,
      sessionTitle: from.title,
      summary: summary.replace(/\s+/g, ' ').trim().slice(0, 200) || `${rows.length} task(s)`,
      createdAt: this.now().toISOString(),
      status: 'open',
      result: null,
      closedAt: null,
      rows,
    };
    this.save([...this.list, p]);
    return p;
  }

  /** Adds the rows you kept (with your edits to their titles); the rest are dropped. */
  async apply(id: string, picks: { id: string; title?: string }[]): Promise<Proposal> {
    const p = this.open(id);
    const store = this.deps.items;
    let added = 0;
    let addedTo = 0;
    const skipped: string[] = [];
    const day = this.now().toISOString().slice(0, 10);
    for (const pick of picks) {
      const row = p.rows.find((r) => r.id === pick.id);
      if (!row) continue;
      const title = (typeof pick.title === 'string' && pick.title.trim()) || row.title;
      const exists = (itemId: string | null) => itemId !== null && store.list().some((i) => i.id === itemId);
      if (row.addToId) {
        if (!exists(row.addToId)) {
          skipped.push(`“${title}” (its item is gone)`);
          continue;
        }
        const target = store.get(row.addToId);
        const note = addedNote({ title, notes: row.notes }, p.sessionTitle, day);
        await store.update(target.id, { notes: target.notes.trim() ? `${target.notes.trimEnd()}\n\n${note}` : note });
        for (const l of row.links) {
          try {
            await store.addLink(target.id, l);
          } catch {
            // Already linked, or full.
          }
        }
        addedTo++;
      } else {
        // A parent removed since (or one that can't hold a task): the task goes to the top instead.
        const parentId = row.parentId && exists(row.parentId) && canHold(store.get(row.parentId).kind, 'task') ? row.parentId : null;
        await store.add({ kind: 'task', title, notes: row.notes, due: row.due, parentId, links: p.sessionId ? [...row.links, { type: 'session', sessionId: p.sessionId }] : row.links });
        added++;
      }
    }
    const parts = [added ? `added ${added} task${added === 1 ? '' : 's'}` : '', addedTo ? `added to ${addedTo} item${addedTo === 1 ? '' : 's'}` : '', skipped.length ? `skipped ${skipped.join(', ')}` : ''].filter(Boolean);
    const result = parts.length ? parts.join(', ').replace(/^./, (c) => c.toUpperCase()) + '.' : 'Nothing added.';
    return this.close(p, 'applied', result);
  }

  dismiss(id: string): Proposal {
    return this.close(this.open(id), 'dismissed', 'Dismissed.');
  }

  private open(id: string): Proposal {
    const p = this.list.find((x) => x.id === id);
    if (!p) throw new ProposalError(404, 'No such proposal.');
    if (p.status !== 'open') throw new ProposalError(409, 'Already handled.');
    return p;
  }

  private close(p: Proposal, status: Proposal['status'], result: string): Proposal {
    const next: Proposal = { ...p, status, result, closedAt: this.now().toISOString() };
    this.save(this.list.map((x) => (x.id === p.id ? next : x)));
    return next;
  }

  private save(list: Proposal[]): void {
    this.list = pruneProposals(list, this.now());
    this.deps.db.setDoc(DOC, { proposals: this.list });
    this.deps.onChange(this.list);
  }
}
