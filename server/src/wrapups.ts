// Wrap-ups (see shared/wrapup.ts): made when a session's pull request merges, when you mark a task done,
// or when you ask; each step runs only when you press its button. One open wrap-up per item or session.

import { randomUUID } from 'node:crypto';
import type { Session } from '../../shared/agents.ts';
import type { Item } from '../../shared/items.ts';
import type { JiraTicket } from '../../shared/jira.ts';
import { pruneWrapUps, wrapUpFinished, wrapUpFor, type WrapTrigger, type WrapUp } from '../../shared/wrapup.ts';
import type { Db } from './db.ts';
import type { ItemStore } from './items.ts';

const DOC = 'wrapups';

export class WrapUpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class WrapUpService {
  private list: WrapUp[] = [];
  private readonly deps: {
    db: Db;
    items: ItemStore;
    tickets: () => Record<string, JiraTicket>;
    jira: { transition: (key: string, id: string) => Promise<unknown>; comment: (key: string, text: string) => Promise<void> };
    slackReply: (channelId: string, threadTs: string, text: string) => Promise<string>;
    onChange: (list: WrapUp[]) => void;
    now?: () => Date;
  };

  constructor(deps: WrapUpService['deps']) {
    this.deps = deps;
    const doc = deps.db.getDoc(DOC) as { wrapups?: unknown } | null;
    this.list = Array.isArray(doc?.wrapups) ? (doc.wrapups as WrapUp[]) : [];
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  get(): WrapUp[] {
    return this.list;
  }

  /**
   * A wrap-up for an item, a session, or both: the open one if there is one, else a new one, or null when
   * there's nothing to follow up (no open ticket, Slack thread or open task).
   */
  make(trigger: WrapTrigger, item: Item | null, session: Session | null): WrapUp | null {
    const open = this.list.find((w) => w.status === 'open' && ((item && w.itemId === item.id) || (session && w.sessionId === session.id)));
    if (open) return open;
    const w = wrapUpFor({ id: randomUUID(), trigger, now: this.now(), item, session, tickets: this.deps.tickets() });
    if (!w) return null;
    this.save([...this.list, w]);
    return w;
  }

  /** Moves the ticket (if you picked a move) and posts the comment (if it isn't empty). */
  async jira(id: string, key: string, opts: { transitionId: string | null; transitionName: string | null; comment: string }): Promise<WrapUp> {
    const w = this.open(id);
    const row = w.jira.find((j) => j.key === key);
    if (!row) throw new WrapUpError(404, 'That ticket isn’t on this wrap-up.');
    if (row.result) throw new WrapUpError(409, 'Already sent.');
    const comment = opts.comment.trim();
    if (!opts.transitionId && !comment) throw new WrapUpError(400, 'Pick a status or write a comment.');
    const done: string[] = [];
    // The comment first: a ticket moved to Done may stop taking comments under some workflows.
    if (comment) {
      await this.deps.jira.comment(key, comment.slice(0, 20_000));
      done.push('commented');
    }
    if (opts.transitionId) {
      await this.deps.jira.transition(key, opts.transitionId);
      done.unshift(`moved to ${opts.transitionName ?? 'the new status'}`);
    }
    const result = done.join(', ').replace(/^./, (c) => c.toUpperCase());
    return this.update(w, { jira: w.jira.map((j) => (j.key === key ? { ...j, comment, result } : j)) });
  }

  async slack(id: string, index: number, text: string): Promise<WrapUp> {
    const w = this.open(id);
    const row = w.slack[index];
    if (!row) throw new WrapUpError(404, 'That thread isn’t on this wrap-up.');
    if (row.result) throw new WrapUpError(409, 'Already sent.');
    const link = await this.deps.slackReply(row.channelId, row.threadTs, text);
    return this.update(w, { slack: w.slack.map((s, i) => (i === index ? { ...s, text: text.trim(), result: link ? `Replied: ${link}` : 'Replied' } : s)) });
  }

  async closeTask(id: string): Promise<WrapUp> {
    const w = this.open(id);
    if (!w.closeTask) throw new WrapUpError(400, 'There’s no task to close.');
    if (w.closeTask.result) throw new WrapUpError(409, 'Already closed.');
    const item = this.deps.items.list().find((i) => i.id === w.closeTask!.itemId);
    if (item && item.status === 'open') await this.deps.items.update(item.id, { status: 'done' });
    return this.update(w, { closeTask: { ...w.closeTask, result: item ? 'Marked done' : 'The task is gone' } });
  }

  dismiss(id: string): WrapUp {
    const w = this.open(id);
    return this.update(w, { status: 'closed', closedAt: this.now().toISOString() });
  }

  private open(id: string): WrapUp {
    const w = this.list.find((x) => x.id === id);
    if (!w) throw new WrapUpError(404, 'No such wrap-up.');
    if (w.status !== 'open') throw new WrapUpError(409, 'This wrap-up is closed.');
    return w;
  }

  /** Saves a change; once every step is done the wrap-up closes itself. */
  private update(w: WrapUp, patch: Partial<WrapUp>): WrapUp {
    let next: WrapUp = { ...w, ...patch };
    if (next.status === 'open' && wrapUpFinished(next)) next = { ...next, status: 'closed', closedAt: this.now().toISOString() };
    this.save(this.list.map((x) => (x.id === w.id ? next : x)));
    return next;
  }

  private save(list: WrapUp[]): void {
    this.list = pruneWrapUps(list, this.now());
    this.deps.db.setDoc(DOC, { wrapups: this.list });
    this.deps.onChange(this.list);
  }
}
