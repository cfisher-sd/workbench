import { describe, expect, it } from 'vitest';
import type { Repo, Session } from '../agents.ts';
import { isDraft, notReadyWhy, workItemsOf, type Item } from '../items.ts';
import { planQueue, queuePlaceStatuses, queueStranded, readyItems, usablePlaces } from '../queue.ts';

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

/** Project p's queue: on, using these places in order. */
const on = (...places: [string, boolean][]) => ({ p: { on: true, places: places.map(([repoId, inPlace]) => ({ repoId, inPlace })) } });

describe('the work queue', () => {
  it('takes only open, ready work items with no agent, in your order', () => {
    const items = world([{ stage: 'ready' }, { stage: 'todo' }, { stage: 'ready', status: 'done' }, { stage: 'ready' }]);
    expect(readyItems(items, []).map((i) => i.id)).toEqual(['w1', 'w4']);
    expect(readyItems(items, [agent({ itemId: 'w1' })]).map((i) => i.id)).toEqual(['w4']);
  });

  it('starts nothing while its project’s queue is off, or with no environment opted in', () => {
    const items = world([{ stage: 'ready' }]);
    expect(planQueue(items, [], [repo('app')], { app: 0 }, {})[0]).toMatchObject({ start: null, waiting: 'Its project’s work queue is off.' });
    expect(planQueue(items, [], [repo('app')], { app: 0 }, { p: { on: false, places: [{ repoId: 'app', inPlace: true }] } })[0]!.waiting).toBe('Its project’s work queue is off.');
    expect(planQueue(items, [], [repo('app')], { app: 0 }, on())[0]!.waiting).toBe('None of its project’s environments is used by the work queue.');
  });

  it('uses only the environments that opt in, in their order', () => {
    const items = world([{ stage: 'ready' }, { stage: 'ready' }]);
    const repos = [repo('a'), repo('b'), repo('c')];
    const plan = planQueue(items, [], repos, { a: 0, b: 0, c: 0 }, on(['c', true], ['b', true]));
    expect(plan.map((e) => e.start?.repoId)).toEqual(['c', 'b']);
    // A factory isn't used unless it opts in, even with room.
    const cube = repo('cube', { hostsWorktrees: true, factoryName: 'Cube trees', worktreeLimit: 4 });
    expect(planQueue(items, [], [cube], { cube: 0 }, on(['cube', true]))[0]!.start).toEqual({ repoId: 'cube', inPlace: true });
    expect(planQueue(items, [], [cube], { cube: 5 }, on(['cube', false]))[0]!.start).toEqual({ repoId: 'cube', inPlace: false });
    // Another project's environment isn't this one's, even if named.
    expect(planQueue(items, [], [repo('app'), repo('x', { projectId: 'other' })], { x: 0 }, on(['x', true]))[0]!.waiting).toBe('None of its project’s environments is used by the work queue.');
  });

  it('starts in a clean, free checkout, one item per checkout', () => {
    const plan = planQueue(world([{ stage: 'ready' }, { stage: 'ready' }]), [], [repo('app')], { app: 0 }, on(['app', true]));
    expect(plan.map((e) => e.start)).toEqual([{ repoId: 'app', inPlace: true }, null]);
    expect(plan[1]!.waiting).toBe('Another ready item is starting in app.');
  });

  it('waits for a checkout with uncommitted changes, or one an agent works in, or one it can’t see yet', () => {
    const items = world([{ stage: 'ready' }]);
    const q = on(['app', true]);
    expect(planQueue(items, [], [repo('app')], { app: 3 }, q)[0]!.waiting).toBe('App has 3 uncommitted changes.');
    expect(planQueue(items, [agent({ inPlace: true, repoId: 'app', ticket: 'SNAP-9' })], [repo('app')], { app: 0 }, q)[0]!.waiting).toBe('SNAP-9’s agent works in app.');
    expect(planQueue(items, [agent({ parked: true, terminal: true, repoId: 'app', title: 'Old' })], [repo('app')], { app: 0 }, q)[0]!.waiting).toBe('“Old”’s Claude is still open in app.');
    expect(planQueue(items, [], [repo('app')], {}, q)[0]!.waiting).toBe('Can’t tell yet whether app has uncommitted changes.');
    // A failed agent doesn't hold it.
    expect(planQueue(items, [agent({ inPlace: true, repoId: 'app', status: 'failed' })], [repo('app')], { app: 0 }, q)[0]!.start).toEqual({ repoId: 'app', inPlace: true });
  });

  it('uses a worktree factory up to its limit, then the next place that opts in, then waits', () => {
    const cube = repo('cube', { kind: 'unity', agentBranch: 'new', hostsWorktrees: true, factoryName: 'Cube trees', worktreeLimit: 2 });
    const items = world([{ stage: 'ready' }, { stage: 'ready' }, { stage: 'ready' }]);
    const plan = planQueue(items, [agent({ repoId: 'cube', itemId: 'other' })], [cube], { cube: 0 }, on(['cube', false]));
    expect(plan.map((e) => e.start)).toEqual([{ repoId: 'cube', inPlace: false }, null, null]);
    expect(plan[1]!.waiting).toBe('Cube trees is at its limit (2 of 2).');
    // With the checkout opted in after it, the next one starts there, and the third waits for both.
    const both = planQueue(items, [agent({ repoId: 'cube', itemId: 'other' })], [cube], { cube: 0 }, on(['cube', false], ['cube', true]));
    expect(both.map((e) => e.start)).toEqual([{ repoId: 'cube', inPlace: false }, { repoId: 'cube', inPlace: true }, null]);
    expect(both[2]!.waiting).toBe('Cube trees is at its limit (2 of 2); another ready item is starting in cube.');
  });

  it('doesn’t count an agent that worked in the checkout itself and left it as holding a worktree', () => {
    const wb = repo('wb', { hostsWorktrees: true, factoryName: 'WB trees', worktreeLimit: 1 });
    const items = world([{ stage: 'ready' }]);
    const left = agent({ repoId: 'wb', itemId: 'old', worktree: '/code/wb' });
    expect(planQueue(items, [left], [wb], {}, on(['wb', false]))[0]!.start).toEqual({ repoId: 'wb', inPlace: false });
    expect(planQueue(items, [agent({ repoId: 'wb', itemId: 'old' })], [wb], {}, on(['wb', false]))[0]!.waiting).toBe('WB trees is at its limit (1 of 1).');
  });

  it('says so when its project has no environments', () => {
    expect(planQueue(world([{ stage: 'ready' }]), [], [repo('app', { projectId: 'other' })], { app: 0 }, on(['app', true]))[0]!.waiting).toBe('Its project has no environments.');
  });
});

describe('where a project’s queue may start, now', () => {
  const cfg = (...places: [string, boolean][]) => on(...places).p;
  it('calls a clean checkout with no agent free, and says what holds one that isn’t', () => {
    const repos = [repo('app'), repo('lib'), repo('web'), repo('ops')];
    const st = queuePlaceStatuses(cfg(['app', true], ['lib', true], ['web', true], ['ops', true]), repos, [agent({ inPlace: true, repoId: 'lib', ticket: 'W-1' })], { app: 0, lib: 0, web: 3 });
    expect(st.map((s) => [s.name, s.free, s.held])).toEqual([
      ['app', true, null],
      ['lib', false, 'W-1’s agent works here.'],
      ['web', false, '3 uncommitted changes.'],
      ['ops', false, 'Can’t tell yet whether it has uncommitted changes.'],
    ]);
    expect(st[1]!.agents.map((a) => a.ticket)).toEqual(['W-1']);
  });

  it('counts a factory’s worktrees against its limit', () => {
    const repos = [repo('app', { hostsWorktrees: true, factoryName: 'App trees', worktreeLimit: 1 })];
    expect(queuePlaceStatuses(cfg(['app', false]), repos, [], {})[0]).toMatchObject({ name: 'App trees', free: true, held: null, limit: 1 });
    expect(queuePlaceStatuses(cfg(['app', false]), repos, [agent({ repoId: 'app' })], {})[0]).toMatchObject({ free: false, held: 'At its limit (1 of 1).' });
  });

  it('agrees with planQueue on which place a ready item takes', () => {
    const items = world([{ stage: 'ready' }]);
    const repos = [repo('app'), repo('lib')];
    const changes = { app: 2, lib: 0 };
    const st = queuePlaceStatuses(cfg(['app', true], ['lib', true]), repos, [], changes);
    expect(st.find((s) => s.free)?.repoId).toBe(planQueue(items, [], repos, changes, on(['app', true], ['lib', true]))[0]!.start?.repoId);
  });
});

describe('a queue with nothing to start work in', () => {
  const cfg = (on: boolean, ...places: [string, boolean][]) => ({ on, places: places.map(([repoId, inPlace]) => ({ repoId, inPlace })) });
  const repos = [repo('app'), repo('trees', { hostsWorktrees: true }), repo('x', { projectId: 'other' })];

  it('counts only the project’s own checkouts used in place and factories that make worktrees', () => {
    const places = usablePlaces(cfg(true, ['app', false], ['gone', true], ['x', true], ['trees', false], ['app', true]), repos, 'p');
    expect(places.map((p) => [p.repoId, p.inPlace])).toEqual([['trees', false], ['app', true]]);
  });

  it('is stranded only while on with no usable place', () => {
    expect(queueStranded(cfg(true), repos, 'p')).toBe(true);
    expect(queueStranded(cfg(true, ['app', false], ['x', true]), repos, 'p')).toBe(true);
    expect(queueStranded(cfg(false), repos, 'p')).toBe(false);
    expect(queueStranded(cfg(true, ['app', true]), repos, 'p')).toBe(false);
  });
});
