import { describe, expect, it } from 'vitest';
import { moveAmongSiblings, type Item } from '../items.ts';
import { workBucket, workMoveDelta } from '../work.ts';

const task = (id: string): Item => ({ id, kind: 'task', parentId: 'th', status: 'open' }) as Item;

describe('work buckets', () => {
  it('buckets by the ticket’s status, else its own', () => {
    expect(workBucket({ status: 'open' }, { category: 'new', missing: false })).toBe('todo');
    expect(workBucket({ status: 'open' }, { category: 'indeterminate', missing: false })).toBe('doing');
    expect(workBucket({ status: 'open' }, { category: 'done', missing: false })).toBe('done');
    expect(workBucket({ status: 'done' }, undefined)).toBe('done');
    expect(workBucket({ status: 'open' }, { category: 'done', missing: true })).toBe('todo');
  });

  it('turns a drop before or after a card into a move among its siblings', () => {
    const items = ['a', 'b', 'c', 'd'].map(task);
    const order = (id: string, target: string, after: boolean) => moveAmongSiblings(items, id, workMoveDelta(items, id, target, after)).map((i) => i.id).join('');
    expect(order('a', 'c', true)).toBe('bcad');
    expect(order('a', 'c', false)).toBe('bacd');
    expect(order('d', 'a', false)).toBe('dabc');
    expect(order('d', 'b', true)).toBe('abdc');
    expect(workMoveDelta(items, 'b', 'a', true)).toBe(0);
  });
});
