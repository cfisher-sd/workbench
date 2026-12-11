import { describe, expect, it } from 'vitest';
import { normalizeItems, type Item } from '../items.ts';
import { addedNote, findItems, proposalRow, pruneProposals, type Proposal } from '../proposals.ts';

const at = '2026-12-10T10:00:00.000Z';
const items: Item[] = normalizeItems([
  { id: 'i1', kind: 'initiative', title: 'Draft swap', createdAt: at },
  { id: 't1', kind: 'task', title: 'Review swap doc', parentId: 'i1', notes: 'From Marcelo', createdAt: at, links: [{ id: 'l', type: 'jira', key: 'SNAP-9' }] },
  { id: 't2', kind: 'task', title: 'Expense report', createdAt: at },
  { id: 't3', kind: 'task', title: 'Old swap spike', status: 'done', createdAt: at },
]);

describe('finding items', () => {
  it('ranks title matches first, then parent and notes; open only unless asked', () => {
    expect(findItems(items, 'swap').map((i) => i.id)).toEqual(['i1', 't1']);
    expect(findItems(items, 'swap', { status: 'all' }).map((i) => i.id)).toEqual(['i1', 't1', 't3']);
    expect(findItems(items, 'marcelo').map((i) => i.id)).toEqual(['t1']);
    expect(findItems(items, 'snap-9')[0]).toMatchObject({ id: 't1', jira: ['SNAP-9'], parent: { id: 'i1', title: 'Draft swap' } });
    expect(findItems(items, '').map((i) => i.id)).toEqual(['i1', 't1', 't2']);
    expect(findItems(items, 'the of')).toHaveLength(3);
    expect(findItems(items, '', { limit: 1 })).toHaveLength(1);
  });
});

describe('proposed rows', () => {
  it('checks ids against your items, and cleans the rest', () => {
    expect(proposalRow({ title: '  Write   it ', parentId: 'i1', due: '2026-02-30', jira: ['snap-1', 'nope'], urls: ['https://x.io', 'javascript:alert(1)'] }, items, 'r')).toEqual({
      id: 'r',
      title: 'Write it',
      notes: '',
      due: null,
      parentId: 'i1',
      addToId: null,
      links: [
        { type: 'jira', key: 'SNAP-1', url: null },
        { type: 'url', url: 'https://x.io' },
      ],
      reason: '',
    });
    expect(proposalRow({ title: 'x', addToId: 't1', parentId: 'i1' }, items, 'r')).toMatchObject({ addToId: 't1', parentId: null });
    expect(proposalRow({ title: 'x', parentId: 't1' }, items, 'r')).toMatch(/must be an initiative or thread; .* is a task \(use addToId/);
    const thread = { ...items.find((i) => i.id === 'i1')!, id: 'th1', kind: 'thread' as const, title: 'A thread' };
    expect(proposalRow({ title: 'x', parentId: 'th1' }, [...items, thread], 'r')).toMatchObject({ parentId: 'th1' });
    expect(proposalRow({ title: 'x', parentId: 'gone' }, items, 'r')).toMatch(/isn’t one of my items/);
    expect(proposalRow({ title: 'x', addToId: 'gone' }, items, 'r')).toMatch(/isn’t one of my items/);
    expect(proposalRow({}, items, 'r')).toMatch(/needs a title/);
  });

  it('notes what was added, and forgets handled batches after a week', () => {
    expect(addedNote({ title: 'Reply', notes: 'Two questions' }, 'Today', '2026-12-10')).toBe('2026-12-10, from Today: Reply\nTwo questions');
    const p = (id: string, status: Proposal['status'], closedAt: string | null): Proposal => ({ id, sessionId: 's', sessionTitle: 'S', summary: 'x', createdAt: '2026-11-01T00:00:00Z', status, result: null, closedAt, rows: [] });
    const now = new Date('2026-12-10T00:00:00Z');
    expect(pruneProposals([p('a', 'open', null), p('b', 'applied', '2026-12-01T00:00:00Z'), p('c', 'dismissed', '2026-12-08T00:00:00Z')], now).map((x) => x.id)).toEqual(['a', 'c']);
  });
});
