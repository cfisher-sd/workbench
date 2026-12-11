// Writes into work items' Jira tickets without asking (see shared/ticketNotes.ts): an agent's
// clarifications, as one comment when its turn ends, and its pull requests, at the top of the description.

import { randomUUID } from 'node:crypto';
import { clarificationsComment, withPr, type Clarification } from '../../shared/ticketNotes.ts';
import type { Db } from './db.ts';

export interface TicketJira {
  configured: () => Promise<boolean>;
  commentDoc: (key: string, body: object) => Promise<void>;
  description: (key: string) => Promise<unknown>;
  setDescription: (key: string, doc: object) => Promise<void>;
}

type Row = { id: string; session_id: string; ticket: string; question: string; answer: string; created_at: string; posted_at: string | null; error: string | null };

const fromRow = (r: Row): Clarification => ({
  id: r.id,
  sessionId: r.session_id,
  ticket: r.ticket,
  question: r.question,
  answer: r.answer,
  createdAt: r.created_at,
  postedAt: r.posted_at,
  error: r.error,
});

export class TicketNotes {
  private readonly deps: { db: Db; jira: TicketJira; onChange?: (ticket: string) => void; log?: (msg: string, err: unknown) => void; now?: () => Date };
  /** One write at a time per ticket, so two triggers never post twice or add a PR twice. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** PRs known to be on their ticket, so a session change doesn't ask the database each time. */
  private readonly added = new Set<string>();
  /** PRs that couldn't be added lately (Jira down, no right to edit): not tried again for a while. */
  private readonly failed = new Map<string, number>();

  constructor(deps: TicketNotes['deps']) {
    this.deps = deps;
    for (const r of deps.db.all<{ ticket: string; url: string }>('SELECT ticket, url FROM ticket_prs')) this.added.add(`${r.ticket} ${r.url}`);
  }

  private now(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  private queued<T>(ticket: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(ticket) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.queues.set(ticket, run);
    return run;
  }

  record(sessionId: string, ticket: string, q: { question: string; answer: string }): Clarification {
    const row: Row = { id: randomUUID(), session_id: sessionId, ticket, question: q.question, answer: q.answer, created_at: this.now(), posted_at: null, error: null };
    this.deps.db.run('INSERT INTO clarifications (id, session_id, ticket, question, answer, created_at) VALUES (?, ?, ?, ?, ?, ?)', row.id, row.session_id, row.ticket, row.question, row.answer, row.created_at);
    this.deps.onChange?.(ticket);
    return fromRow(row);
  }

  list(ticket: string): Clarification[] {
    return this.deps.db.all<Row>('SELECT * FROM clarifications WHERE ticket = ? ORDER BY created_at', ticket).map(fromRow);
  }

  /** Posts what's waiting (one session's, or everyone's): one comment per ticket. A failure is kept and tried next time. */
  async post(sessionId?: string): Promise<void> {
    const waiting = this.deps.db
      .all<Row>(`SELECT * FROM clarifications WHERE posted_at IS NULL${sessionId ? ' AND session_id = ?' : ''} ORDER BY created_at`, ...(sessionId ? [sessionId] : []))
      .map(fromRow);
    if (waiting.length === 0 || !(await this.deps.jira.configured())) return;
    for (const ticket of new Set(waiting.map((c) => c.ticket))) {
      await this.queued(ticket, async () => {
        // Read again inside the queue: another post may have taken them already.
        const ids = waiting.filter((c) => c.ticket === ticket).map((c) => c.id);
        const rows = this.deps.db.all<Row>(`SELECT * FROM clarifications WHERE posted_at IS NULL AND id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`, ...ids);
        if (rows.length === 0) return;
        const mark = (sql: string, ...v: (string | null)[]) => this.deps.db.run(`UPDATE clarifications SET ${sql} WHERE id IN (${rows.map(() => '?').join(',')})`, ...v, ...rows.map((r) => r.id));
        try {
          await this.deps.jira.commentDoc(ticket, clarificationsComment(rows));
          mark('posted_at = ?, error = NULL', this.now());
        } catch (err) {
          mark('error = ?', (err as Error).message.slice(0, 300));
          this.deps.log?.(`Couldn’t comment on ${ticket}`, err);
        }
        this.deps.onChange?.(ticket);
      });
    }
  }

  /**
   * Puts a pull request in its ticket's description, once: after that (or if the description already
   * linked it) it's remembered, so one taken out by hand isn't put back. Says what happened: 'added',
   * 'there' (done before, or the description already links it), 'off' (Jira isn't set up), or the error.
   * A failure waits half an hour before it's tried again, unless `now`.
   */
  async addPr(ticket: string, pr: { number: number; title: string; url: string }, o: { now?: boolean } = {}): Promise<'added' | 'there' | 'off' | { error: string }> {
    const id = `${ticket} ${pr.url}`;
    if (this.added.has(id)) return 'there';
    if (!o.now && Date.now() - (this.failed.get(id) ?? 0) < 30 * 60_000) return { error: 'It failed a moment ago; it’s tried again later.' };
    return this.queued(ticket, async () => {
      if (this.added.has(id)) return 'there' as const;
      if (!(await this.deps.jira.configured())) return 'off' as const;
      try {
        const next = withPr(await this.deps.jira.description(ticket), pr);
        if (next) await this.deps.jira.setDescription(ticket, next);
        this.added.add(id);
        this.failed.delete(id);
        this.deps.db.run('INSERT OR IGNORE INTO ticket_prs (ticket, url, added_at) VALUES (?, ?, ?)', ticket, pr.url, this.now());
        return next ? ('added' as const) : ('there' as const);
      } catch (err) {
        this.failed.set(id, Date.now());
        this.deps.log?.(`Couldn’t add ${pr.url} to ${ticket}`, err);
        return { error: err instanceof Error ? err.message : String(err) };
      }
    });
  }
}
