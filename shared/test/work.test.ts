import { describe, expect, it } from 'vitest';
import { moveAmongSiblings, type Item } from '../items.ts';
import { mentionsKey, ticketStage, workBucket, workMoveDelta } from '../work.ts';

const task = (id: string): Item => ({ id, kind: 'task', parentId: 'th', status: 'open' }) as Item;

describe('work buckets', () => {
  it('buckets one with no ticket by where you put it', () => {
    expect(workBucket({ status: 'open', stage: 'todo' }, undefined)).toBe('todo');
    expect(workBucket({ status: 'open', stage: 'doing' }, undefined)).toBe('doing');
    expect(workBucket({ status: 'done', stage: 'doing' }, undefined)).toBe('done');
    expect(workBucket({ status: 'open', stage: 'ready' }, undefined)).toBe('ready');
    expect(workBucket({ status: 'done', stage: 'ready' }, undefined)).toBe('done');
  });
  it('puts a ticket still to do that’s marked ready to go in Ready to go', () => {
    const todo = { status: 'To Do', category: 'new', missing: false } as const;
    expect(workBucket({ status: 'open', stage: 'ready' }, todo)).toBe('ready');
    expect(workBucket({ status: 'open', stage: 'todo' }, todo)).toBe('todo');
    // Jira's ahead of the tick: started, it's in progress.
    expect(workBucket({ status: 'open', stage: 'ready' }, { status: 'In Progress', category: 'indeterminate', missing: false })).toBe('doing');
    expect(workBucket({ status: 'open', stage: 'ready' }, { status: 'Done', category: 'done', missing: false })).toBe('done');
  });
  it('buckets by the ticket’s status, else its own', () => {
    expect(workBucket({ status: 'open' }, { status: 'To Do', category: 'new', missing: false })).toBe('todo');
    expect(workBucket({ status: 'open' }, { status: 'In Progress', category: 'indeterminate', missing: false })).toBe('doing');
    expect(workBucket({ status: 'open' }, { status: 'Ready For Review', category: 'indeterminate', missing: false })).toBe('doing');
    expect(workBucket({ status: 'open' }, { status: 'Ready for QA', category: 'indeterminate', missing: false })).toBe('qa');
    expect(workBucket({ status: 'open' }, { status: 'Done', category: 'done', missing: false })).toBe('done');
    expect(workBucket({ status: 'done' }, undefined)).toBe('done');
    expect(workBucket({ status: 'open' }, { status: 'Done', category: 'done', missing: true })).toBe('todo');
  });

  it('tells review and QA statuses from the rest of in progress', () => {
    const stage = (status: string, category: 'new' | 'indeterminate' | 'done' = 'indeterminate') => ticketStage({ status, category });
    expect(stage('Ready For Review')).toBe('review');
    expect(stage('In PR')).toBe('review');
    expect(stage('Code Review')).toBe('review');
    expect(stage('Ready for QA')).toBe('qa');
    expect(stage('In QA')).toBe('qa');
    expect(stage('Testing')).toBe('qa');
    expect(stage('In Progress')).toBeNull();
    expect(stage('Blocked')).toBeNull();
    expect(stage('Approved')).toBeNull();
    // Only while it's in progress: a done "QA Passed" is done.
    expect(stage('QA Passed', 'done')).toBeNull();
  });

  it('finds a ticket key as a whole word in a PR title or branch', () => {
    expect(mentionsKey('SNAP-67332: Add quantity badge', 'SNAP-67332')).toBe(true);
    expect(mentionsKey('cfish/snap-67332-frak-add-number-label', 'SNAP-67332')).toBe(true);
    expect(mentionsKey('cfish/snap-673321-other', 'SNAP-67332')).toBe(false);
    expect(mentionsKey('XSNAP-67332', 'SNAP-67332')).toBe(false);
    expect(mentionsKey('anything', '')).toBe(false);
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
