// Wrapping up: when a session's pull request merges or you mark a task done, Workbench drafts the
// follow-ups that close the loop where the work came from: move and comment on its Jira tickets, reply
// in the Slack threads linked to it, and close the task. Each one waits on the Assistant tab for you to
// edit and press its button; nothing goes out on its own.

import type { Session } from './agents.ts';
import type { Item } from './items.ts';
import type { JiraTicket } from './jira.ts';
import { parsePermalink } from './slack.ts';

export type WrapTrigger = 'merged' | 'done' | 'manual';

export interface WrapPr {
  number: number;
  url: string;
  title: string;
}

export interface WrapJira {
  key: string;
  summary: string;
  /** Its status when the wrap-up was made. */
  status: string;
  url: string | null;
  comment: string;
  /** "Moved to Done, commented." once you've sent it. */
  result: string | null;
}

export interface WrapSlack {
  permalink: string;
  channelId: string;
  /** The thread to reply in: the linked message's thread, or the thread it starts. */
  threadTs: string;
  label: string;
  text: string;
  result: string | null;
}

export interface WrapUp {
  id: string;
  trigger: WrapTrigger;
  title: string;
  itemId: string | null;
  sessionId: string | null;
  pr: WrapPr | null;
  createdAt: string;
  status: 'open' | 'closed';
  closedAt: string | null;
  jira: WrapJira[];
  slack: WrapSlack[];
  /** The task to mark done, while it's open. */
  closeTask: { itemId: string; title: string; result: string | null } | null;
}

/** "Fixed in …" for Jira: plain text, turned into Jira's format when sent. */
export function jiraComment(title: string, pr: WrapPr | null): string {
  return pr ? `Done in PR #${pr.number}: ${pr.title}\n${pr.url}` : `Done: ${title}`;
}

/** The Slack reply: short, with the pull request when there is one. */
export function slackReply(title: string, pr: WrapPr | null): string {
  return pr ? `This is done: ${pr.title} (${pr.url})` : `This is done: ${title}`;
}

export interface WrapInput {
  id: string;
  trigger: WrapTrigger;
  now: Date;
  item: Item | null;
  session: Session | null;
  /** Every ticket Workbench knows, by key. */
  tickets: Record<string, JiraTicket>;
}

/**
 * The follow-ups for an item, a session, or both, or null when there's nothing to do. Tickets come from
 * the item's links and the session's ticket, and are left out once done in Jira; Slack threads come from
 * the item's Slack links; the task is offered for closing while it's open.
 */
export function wrapUpFor(w: WrapInput): WrapUp | null {
  const { item, session } = w;
  const pr: WrapPr | null = session?.pr ? { number: session.pr.number, url: session.pr.url, title: session.pr.title } : null;
  const title = item?.title ?? session?.title ?? 'This work';
  const keys = [...new Set([...(item?.links ?? []).flatMap((l) => (l.type === 'jira' ? [l.key] : [])), ...(session?.ticket ? [session.ticket] : [])])];
  const jira: WrapJira[] = keys.flatMap((key) => {
    const t = w.tickets[key];
    if (t?.category === 'done') return [];
    return [{ key, summary: t?.summary ?? '', status: t?.status ?? '', url: t?.url ?? null, comment: jiraComment(title, pr), result: null }];
  });
  const slack: WrapSlack[] = (item?.links ?? []).flatMap((l) => {
    if (l.type !== 'url') return [];
    const ref = parsePermalink(l.url);
    if (!ref) return [];
    return [{ permalink: l.url, channelId: ref.channelId, threadTs: ref.threadTs ?? ref.ts, label: l.label, text: slackReply(title, pr), result: null }];
  });
  const closeTask = item && item.kind === 'task' && item.status === 'open' ? { itemId: item.id, title: item.title, result: null } : null;
  if (jira.length === 0 && slack.length === 0 && !closeTask) return null;
  return {
    id: w.id,
    trigger: w.trigger,
    title,
    itemId: item?.id ?? null,
    sessionId: session?.id ?? null,
    pr,
    createdAt: w.now.toISOString(),
    status: 'open',
    closedAt: null,
    jira,
    slack,
    closeTask,
  };
}

/** Closed wrap-ups stay a week; at most 50. */
export function pruneWrapUps(list: readonly WrapUp[], now: Date): WrapUp[] {
  const cutoff = now.getTime() - 7 * 86_400_000;
  return list.filter((w) => w.status === 'open' || Date.parse(w.closedAt ?? w.createdAt) >= cutoff).slice(-50);
}

/** Every step has been sent or done. */
export function wrapUpFinished(w: WrapUp): boolean {
  return w.jira.every((j) => j.result !== null) && w.slack.every((s) => s.result !== null) && (w.closeTask === null || w.closeTask.result !== null);
}
