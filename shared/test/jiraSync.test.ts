import { describe, expect, it } from 'vitest';
import type { Item } from '../items.ts';
import { reviewTransition, startTransition, type JiraTicket, type StatusCategory } from '../jira.ts';
import { artifactKeys, inboxKeys, syncItems } from '../jiraSync.ts';

const NOW = new Date('2026-12-09T20:00:00Z');

function item(id: string, keys: string[], extra: Partial<Item> = {}): Item {
  return {
    id,
    kind: 'task',
    title: id,
    notes: '',
    status: 'open',
    parentId: null,
    due: null,
    links: keys.map((key, n) => ({ id: `${id}-l${n}`, type: 'jira' as const, key, url: null })),
    closedBy: null,
    importance: null, pinnedFirst: false, reached: null, stage: 'todo', workItem: false, path: null, files: [], taskList: [], artifacts: [], fileInfo: {},
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    doneAt: null,
    history: [],
    titleSource: null,
    flag: null,
    setup: null,
    ...extra,
  };
}

function t(key: string, category: StatusCategory, extra: Partial<JiraTicket> = {}): JiraTicket {
  const status = category === 'done' ? 'Done' : category === 'indeterminate' ? 'In Progress' : 'To Do';
  return { key, summary: `${key} summary`, status, category, issueType: 'Task', level: 0, parent: null, assignee: 'Me', mine: true, updated: '2026-12-08T00:00:00Z', url: `https://x.atlassian.net/browse/${key}`, ...extra };
}

const map = (...ts: JiraTicket[]) => Object.fromEntries(ts.map((x) => [x.key, x]));

describe('syncItems', () => {
  it('closes a thread when all its work items’ tickets are done', () => {
    const thread = item('th', [], { kind: 'thread' });
    const w1 = item('w1', ['SNAP-1'], { parentId: 'th' });
    const w2 = item('w2', ['SNAP-2'], { parentId: 'th' });
    const open = syncItems([thread, w1, w2], map(t('SNAP-1', 'done'), t('SNAP-2', 'indeterminate')), {}, NOW).items;
    expect(open.find((i) => i.id === 'th')!.status).toBe('open');
    const done = syncItems([thread, w1, w2], map(t('SNAP-1', 'done'), t('SNAP-2', 'done')), {}, NOW).items;
    expect(done.find((i) => i.id === 'th')).toMatchObject({ status: 'done', closedBy: 'jira' });
  });

  it('closes an item when every linked ticket is done, and not before', () => {
    const items = [item('a', ['S-1', 'S-2'])];
    expect(syncItems(items, map(t('S-1', 'done'), t('S-2', 'indeterminate')), {}, NOW).changed).toBe(false);
    const r = syncItems(items, map(t('S-1', 'done'), t('S-2', 'done')), {}, NOW);
    expect(r.items[0]).toMatchObject({ status: 'done', closedBy: 'jira' });
    expect(r.items[0]!.history.at(-1)!.text).toBe('Closed by Jira: all 2 tickets are done');
  });

  it('waits while a ticket is unknown or missing', () => {
    expect(syncItems([item('a', ['S-1', 'S-2'])], map(t('S-1', 'done')), {}, NOW).changed).toBe(false);
    expect(syncItems([item('a', ['S-1', 'S-2'])], map(t('S-1', 'done'), t('S-2', 'done', { missing: true })), {}, NOW).changed).toBe(false);
  });

  it('reopens what Jira closed, with a flag, when a ticket comes back', () => {
    const closed = item('a', ['S-1'], { status: 'done', closedBy: 'jira', doneAt: '2026-12-02T00:00:00Z' });
    const r = syncItems([closed], map(t('S-1', 'indeterminate')), map(t('S-1', 'done')), NOW);
    expect(r.items[0]).toMatchObject({ status: 'open', closedBy: null, doneAt: null });
    expect(r.items[0]!.flag!.text).toBe('Reopened: S-1 moved from Done to In Progress');
  });

  it('reopens what you closed only when a ticket moves back from Done; dropped stays dropped', () => {
    const mine = item('a', ['S-1'], { status: 'done', closedBy: 'you' });
    expect(syncItems([mine], map(t('S-1', 'indeterminate')), map(t('S-1', 'indeterminate')), NOW).changed).toBe(false);
    expect(syncItems([mine], map(t('S-1', 'new')), map(t('S-1', 'done')), NOW).items[0]!.status).toBe('open');
    const dropped = item('b', ['S-1'], { status: 'dropped', closedBy: 'you' });
    expect(syncItems([dropped], map(t('S-1', 'new')), map(t('S-1', 'done')), NOW).changed).toBe(false);
  });

  it('follows the ticket summary until renamed', () => {
    const following = item('a', ['S-1'], { title: 'old', titleSource: 'S-1' });
    expect(syncItems([following], map(t('S-1', 'new', { summary: 'new' })), {}, NOW).items[0]!.title).toBe('new');
    const renamed = item('a', ['S-1'], { title: 'mine' });
    expect(syncItems([renamed], map(t('S-1', 'new', { summary: 'new' })), {}, NOW).changed).toBe(false);
  });

  it('ignores items without Jira links', () => {
    const items = [item('a', [])];
    expect(syncItems(items, {}, {}, NOW).items[0]).toBe(items[0]);
  });
});

describe('inboxKeys', () => {
  it('lists my open, unlinked, undismissed tickets, newest first', () => {
    const tickets = map(
      t('S-1', 'new', { updated: '2026-12-01T00:00:00Z' }),
      t('S-2', 'indeterminate', { updated: '2026-12-05T00:00:00Z' }),
      t('S-3', 'new'),
      t('S-4', 'new', { mine: false }),
      t('S-5', 'done'),
      t('S-6', 'new', { missing: true }),
      t('S-7', 'new'),
    );
    expect(inboxKeys(tickets, [item('a', ['S-3'])], new Set(['S-7']))).toEqual(['S-2', 'S-1']);
  });
  it('fetches the tickets artifacts point at, without linking them', () => {
    const art = (url: string) => ({ file: 'artifacts/a.md', title: 'a', url, about: '', at: null });
    const t = item('t', [], { kind: 'thread', artifacts: [art('https://x.atlassian.net/browse/SNAP-9'), art('https://example.com/doc')] });
    expect([...artifactKeys([t])]).toEqual(['SNAP-9']);
  });
});

describe('startTransition', () => {
  const t = (id: string, name: string, to: string, category: 'new' | 'indeterminate' | 'done') => ({ id, name, to, category });
  it('picks the move into In Progress', () => {
    expect(startTransition([t('1', 'Block', 'Blocked', 'indeterminate'), t('2', 'Start', 'In Progress', 'indeterminate'), t('3', 'Done', 'Done', 'done')])?.id).toBe('2');
    expect(startTransition([t('1', 'Review', 'In Review', 'indeterminate'), t('3', 'Done', 'Done', 'done')])?.id).toBe('1');
    expect(startTransition([t('3', 'Done', 'Done', 'done')])).toBeNull();
  });
});

describe('reviewTransition', () => {
  const t = (id: string, name: string, to: string, category: 'new' | 'indeterminate' | 'done') => ({ id, name, to, category });
  it('picks the move into review once the pull request is up, Ready For Review first', () => {
    expect(reviewTransition([t('1', 'Block', 'Blocked', 'indeterminate'), t('2', 'Code Review', 'In Review', 'indeterminate'), t('3', 'Send', 'Ready For Review', 'indeterminate')])?.id).toBe('3');
    expect(reviewTransition([t('1', 'Block', 'Blocked', 'indeterminate'), t('2', 'Code Review', 'In Review', 'indeterminate')])?.id).toBe('2');
    expect(reviewTransition([t('1', 'Start', 'In Progress', 'indeterminate'), t('3', 'Reviewed', 'Done', 'done')])).toBeNull();
  });
});
