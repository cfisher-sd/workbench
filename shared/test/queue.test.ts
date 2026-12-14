import { describe, expect, it } from 'vitest';
import type { Repo, Session } from '../agents.ts';
import { isDraft, notReadyWhy, workItemsOf, type Item } from '../items.ts';
import { planQueue, readyItems } from '../queue.ts';

function item(id: string, extra: Partial<Item> = {}): Item {
  return {
    id, kind: 'task', title: id, notes: '', status: 'open', parentId: null, due: null, links: [], closedBy: null,
    importance: null, pinnedFirst: false, reached: null, stage: 'todo', workItem: false, path: null, files: [], taskList: [], artifacts: [], fileInfo: {},
    createdAt: '', updatedAt: '', doneAt: null, history: [], titleSource: null, flag: null, setup: null, ...extra,
  };
}

const repo = (id: string, extra: Partial<Repo> = {}): Repo =>
  ({ id, name: id, path: `/code/${id}`, projectId: 'p', kind: 'web', hostsWorktrees: false, factoryName: '', worktreeLimit: 0, agentBranch: 'current', ...extra }) as Repo;
const agent = (extra: Partial<Session>): Session => ({ id: 's', kind: 'agent', status: 'ready', inPlace: false, parked: false, terminal: false, ticket: null, title: 'T', itemId: null, createdAt: '', worktree: '/trees/t', ...extra }) as Session;

/** A project tracking its own work (tickets: none), a thread in it, and these work items under the thread. */
function world(work: Partial<Item>[], tickets: 'none' | 'jira' = 'none'): Item[] {
  return [
    item('p', { kind: 'project', setup: { tickets } }),
    item('t', { kind: 'thread', parentId: 'p' }),
    ...work.map((w, n) => item(`w${n + 1}`, { parentId: 't', workItem: true, ...w })),
  ];
}

describe('work items before their tickets', () => {
  it('counts a task made as a work item as one in a Jira project, as a draft until it has a ticket', () => {
    const items = world([{}, { workItem: false }], 'jira');
    expect(workItemsOf(items, 't').map((i) => i.id)).toEqual(['w1']);
    expect(isDraft(items, items.find((i) => i.id === 'w1')!)).toBe(true);
    expect(notReadyWhy(items, items.find((i) => i.id === 'w1')!)).toBe('Create its Jira ticket first.');
    const ticketed = world([{ links: [{ id: 'l', type: 'jira', key: 'SNAP-1', url: null }] }], 'jira');
    expect(isDraft(ticketed, ticketed.find((i) => i.id === 'w1')!)).toBe(false);
    expect(notReadyWhy(ticketed, ticketed.find((i) => i.id === 'w1')!)).toBeNull();
  });

  it('lets a project’s own work item be ready, but not a task that isn’t a work item or one that’s done', () => {
    const items = world([{}, { status: 'done' }]);
    expect(notReadyWhy(items, items.find((i) => i.id === 'w1')!)).toBeNull();
    expect(notReadyWhy(items, items.find((i) => i.id === 'w2')!)).toBe('Reopen it first.');
    expect(notReadyWhy(items, item('loose'))).toBe('Only a work item can be ready.');
  });
});

describe('the work queue', () => {
  it('takes only open, ready work items with no agent, in your order', () => {
    const items = world([{ stage: 'ready' }, { stage: 'todo' }, { stage: 'ready', status: 'done' }, { stage: 'ready' }]);
    expect(readyItems(items, []).map((i) => i.id)).toEqual(['w1', 'w4']);
    expect(readyItems(items, [agent({ itemId: 'w1' })]).map((i) => i.id)).toEqual(['w4']);
  });

  it('starts in a clean, free checkout, one item per checkout', () => {
    const plan = planQueue(world([{ stage: 'ready' }, { stage: 'ready' }]), [], [repo('app')], { app: 0 });
    expect(plan.map((e) => e.start)).toEqual([{ repoId: 'app', inPlace: true }, null]);
    expect(plan[1]!.waiting).toBe('Another ready item is starting in app.');
  });

  it('waits for a checkout with uncommitted changes, or one an agent works in, or one it can’t see yet', () => {
    const items = world([{ stage: 'ready' }]);
    expect(planQueue(items, [], [repo('app')], { app: 3 })[0]!.waiting).toBe('App has 3 uncommitted changes.');
    expect(planQueue(items, [agent({ inPlace: true, repoId: 'app', ticket: 'SNAP-9' })], [repo('app')], { app: 0 })[0]!.waiting).toBe('SNAP-9’s agent works in app.');
    expect(planQueue(items, [agent({ parked: true, terminal: true, repoId: 'app', title: 'Old' })], [repo('app')], { app: 0 })[0]!.waiting).toBe('“Old”’s Claude is still open in app.');
    expect(planQueue(items, [], [repo('app')], {})[0]!.waiting).toBe('Can’t tell yet whether app has uncommitted changes.');
    // A failed agent doesn't hold it.
    expect(planQueue(items, [agent({ inPlace: true, repoId: 'app', status: 'failed' })], [repo('app')], { app: 0 })[0]!.start).toEqual({ repoId: 'app', inPlace: true });
  });

  it('uses a worktree factory up to its limit, then waits rather than taking the checkout', () => {
    const cube = repo('cube', { kind: 'unity', agentBranch: 'new', hostsWorktrees: true, factoryName: 'Cube trees', worktreeLimit: 2 });
    const items = world([{ stage: 'ready' }, { stage: 'ready' }, { stage: 'ready' }]);
    const plan = planQueue(items, [agent({ repoId: 'cube', itemId: 'other' })], [cube], { cube: 0 });
    expect(plan.map((e) => e.start)).toEqual([{ repoId: 'cube', inPlace: false }, null, null]);
    expect(plan[1]!.waiting).toBe('Cube trees is at its limit (2 of 2).');
  });

  it('doesn’t count an agent that worked in the checkout itself and left it as holding a worktree', () => {
    const wb = repo('wb', { hostsWorktrees: true, factoryName: 'WB trees', worktreeLimit: 1 });
    const items = world([{ stage: 'ready' }]);
    const left = agent({ repoId: 'wb', itemId: 'old', worktree: '/code/wb' });
    expect(planQueue(items, [left], [wb], {})[0]!.start).toEqual({ repoId: 'wb', inPlace: false });
    expect(planQueue(items, [agent({ repoId: 'wb', itemId: 'old' })], [wb], {})[0]!.waiting).toBe('WB trees is at its limit (1 of 1).');
  });

  it('says so when its project has no environments', () => {
    expect(planQueue(world([{ stage: 'ready' }]), [], [repo('app', { projectId: 'other' })], { app: 0 })[0]!.waiting).toBe('Its project has no environments.');
  });
});
