import { describe, expect, it } from 'vitest';
import { cleanTitle, moveOpenItem, normalizeItems, splitItems, TITLE_MAX, type WorkItem } from '../workItems.ts';

function item(id: string, status: 'open' | 'done' = 'open', doneAt: string | null = null): WorkItem {
  return { id, title: id, details: '', page: null, status, createdAt: '2026-12-09T00:00:00Z', updatedAt: '2026-12-09T00:00:00Z', doneAt };
}

describe('work items', () => {
  it('cleans titles to one capped line', () => {
    expect(cleanTitle('  Fix\n the   sidebar ')).toBe('Fix the sidebar');
    expect(cleanTitle('x'.repeat(400))).toHaveLength(TITLE_MAX);
    expect(cleanTitle(42)).toBe('');
  });

  it('drops broken and repeated saved items', () => {
    const items = normalizeItems([item('a'), { id: 'b' }, item('a'), 'junk', { ...item('c'), status: 'weird' }]);
    expect(items.map((i) => i.id)).toEqual(['a', 'c']);
    expect(items[1]!.status).toBe('open');
  });

  it('lists open items in order, then done items newest first', () => {
    const { open, done } = splitItems([item('a'), item('x', 'done', '2026-12-01'), item('b'), item('y', 'done', '2026-12-05')]);
    expect(open.map((i) => i.id)).toEqual(['a', 'b']);
    expect(done.map((i) => i.id)).toEqual(['y', 'x']);
  });

  it('moves open items among themselves, clamped', () => {
    const items = [item('a'), item('b'), item('c'), item('x', 'done', '2026-12-01')];
    expect(moveOpenItem(items, 'c', -1).map((i) => i.id)).toEqual(['a', 'c', 'b', 'x']);
    expect(moveOpenItem(items, 'a', -3).map((i) => i.id)).toEqual(['a', 'b', 'c', 'x']);
  });
});
