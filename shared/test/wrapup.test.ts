import { describe, expect, it } from 'vitest';
import type { Session } from '../agents.ts';
import { normalizeItems } from '../items.ts';
import type { JiraTicket } from '../jira.ts';
import { wrapUpFinished, wrapUpFor } from '../wrapup.ts';

const at = '2026-12-10T10:00:00.000Z';
const ticket = (key: string, category: JiraTicket['category']): JiraTicket => ({ key, summary: `${key} summary`, status: category === 'done' ? 'Done' : 'In Progress', category, issueType: 'Task', level: 0, parent: null, assignee: null, mine: true, updated: at, url: `https://x/browse/${key}` });
const tickets = { 'SNAP-1': ticket('SNAP-1', 'indeterminate'), 'SNAP-2': ticket('SNAP-2', 'done') };
const [task] = normalizeItems([
  {
    id: 't',
    kind: 'task',
    title: 'Fix login',
    createdAt: at,
    links: [
      { id: 'a', type: 'jira', key: 'SNAP-1' },
      { id: 'b', type: 'jira', key: 'SNAP-2' },
      { id: 'c', type: 'url', url: 'https://sd.slack.com/archives/C1/p1765000000000100', label: 'Pat' },
      { id: 'd', type: 'url', url: 'https://example.com/doc', label: 'Doc' },
    ],
  },
]);
const session = { id: 's', kind: 'agent', title: 'Fix login', ticket: 'SNAP-3', pr: { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Fix the login', state: 'MERGED' } } as unknown as Session;

describe('wrap-ups', () => {
  it('collects open tickets, Slack threads and the open task, with drafts naming the PR', () => {
    const w = wrapUpFor({ id: 'w', trigger: 'merged', now: new Date(at), item: task!, session, tickets })!;
    // SNAP-2 is done in Jira already; SNAP-3 is the session's own ticket, unknown here.
    expect(w.jira.map((j) => [j.key, j.status])).toEqual([
      ['SNAP-1', 'In Progress'],
      ['SNAP-3', ''],
    ]);
    expect(w.jira[0]!.comment).toBe('Done in PR #7: Fix the login\nhttps://github.com/o/r/pull/7');
    // A top-level message: reply in the thread it starts. The non-Slack link is ignored.
    expect(w.slack).toEqual([expect.objectContaining({ channelId: 'C1', threadTs: '1765000000.000100', text: 'This is done: Fix the login (https://github.com/o/r/pull/7)' })]);
    expect(w.closeTask).toEqual({ itemId: 't', title: 'Fix login', result: null });
    expect(wrapUpFinished(w)).toBe(false);
    expect(wrapUpFinished({ ...w, jira: w.jira.map((j) => ({ ...j, result: 'x' })), slack: w.slack.map((s) => ({ ...s, result: 'x' })), closeTask: { ...w.closeTask!, result: 'x' } })).toBe(true);
  });

  it('is null when there’s nothing to follow up', () => {
    const [bare] = normalizeItems([{ id: 'b', kind: 'task', title: 'Done thing', status: 'done', createdAt: at }]);
    expect(wrapUpFor({ id: 'w', trigger: 'done', now: new Date(at), item: bare!, session: null, tickets })).toBeNull();
  });
});
