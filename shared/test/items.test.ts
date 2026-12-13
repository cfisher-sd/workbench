import { describe, expect, it } from 'vitest';
import { isWorkItem, projectOf, workItemsOf, boardColumn, byFolder, deriveKinds, placeBeside, canMoveInto, cleanDay, dueLabel, initiativeOrder, moveToColumn, lastActivity, makeLink, moveAmongSiblings, normalizeItems, parseJiraRef, pathOf, progress, taskSections, type Item } from '../items.ts';

const NOW = new Date(2026, 11, 9, 12, 0);

function item(id: string, extra: Partial<Item> = {}): Item {
  return {
    id,
    kind: 'task',
    title: id,
    notes: '',
    status: 'open',
    parentId: null,
    due: null,
    links: [],
    closedBy: null,
    importance: null, pinnedFirst: false, reached: null, stage: 'todo', path: null, files: [], taskList: [], artifacts: [], fileInfo: {},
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

describe('own work items', () => {
  const jira = { id: 'l1', type: 'jira' as const, key: 'SNAP-1', url: null };
  const world = (tickets: 'jira' | 'none') => [
    item('p', { kind: 'project', setup: { tickets, environments: [], inbox: false } }),
    item('t', { kind: 'thread', parentId: 'p' }),
    item('a', { parentId: 't', links: [jira] }),
    item('b', { parentId: 't' }),
  ];
  it('are every tracked task under a thread where the project tracks its own, else only Jira ones', () => {
    expect(workItemsOf(world('jira'), 't').map((i) => i.id)).toEqual(['a']);
    expect(workItemsOf(world('none'), 't').map((i) => i.id)).toEqual(['a', 'b']);
    const w = world('none');
    expect(isWorkItem(w, w[3]!)).toBe(true);
    expect(isWorkItem(world('jira'), world('jira')[3]!)).toBe(false);
    expect(projectOf(w, w[3]!)?.id).toBe('p');
  });
});

describe('byFolder', () => {
  it('orders by folder name as read from disk, whatever changed', () => {
    const z = item('z', { kind: 'thread', path: 'P/Alpha/zebra', updatedAt: '2026-12-09T00:00:00Z', status: 'done' });
    const a = item('a', { kind: 'initiative', path: 'P/Alpha/Apple' });
    const b = item('b', { kind: 'thread', path: 'P/Alpha/banana' });
    const none = item('n', { kind: 'thread', path: null });
    expect([none, z, b, a].sort(byFolder).map((i) => i.id)).toEqual(['a', 'b', 'z', 'n']);
  });
});

describe('placeBeside', () => {
  const kids = (list: Item[], pid: string) => list.filter((i) => i.parentId === pid).map((i) => i.id);
  const all = [item('a', { kind: 'thread', parentId: 'x' }), item('b', { kind: 'thread', parentId: 'x' }), item('c', { kind: 'thread', parentId: 'x' }), item('d', { kind: 'thread', parentId: 'y' })];
  it('reorders among siblings', () => {
    expect(kids(placeBeside(all, 'c', 'a', false), 'x')).toEqual(['c', 'a', 'b']);
    expect(kids(placeBeside(all, 'a', 'c', true), 'x')).toEqual(['b', 'c', 'a']);
    expect(kids(placeBeside(all, 'a', 'b', true), 'x')).toEqual(['b', 'a', 'c']);
  });
  it('moves under the other’s parent', () => {
    const next = placeBeside(all, 'd', 'b', false);
    expect(kids(next, 'x')).toEqual(['a', 'd', 'b', 'c']);
    expect(kids(next, 'y')).toEqual([]);
  });
  it('leaves the list alone for itself or what isn’t there', () => {
    expect(placeBeside(all, 'a', 'a', true)).toEqual(all);
    expect(placeBeside(all, 'a', 'nope', true)).toEqual(all);
  });
});

describe('canMoveInto', () => {
  const p = item('p', { kind: 'project' });
  const a = item('a', { kind: 'initiative', parentId: 'p' });
  const b = item('b', { kind: 'initiative', parentId: 'p' });
  const sub = item('sub', { kind: 'initiative', parentId: 'a' });
  const t = item('t', { kind: 'thread', parentId: 'sub' });
  const all = [p, a, b, sub, t];
  it('moves into what can hold it', () => {
    expect(canMoveInto(all, t, b)).toBe(true);
    expect(canMoveInto(all, sub, b)).toBe(true);
    expect(canMoveInto(all, sub, p)).toBe(true);
  });
  it('moves into a thread, which then holds it', () => {
    expect(canMoveInto(all, t, p)).toBe(true);
    expect(canMoveInto(all, b, t)).toBe(true);
  });
  it('refuses its own parent, itself and what is under it', () => {
    expect(canMoveInto(all, a, t)).toBe(false);
    expect(canMoveInto(all, sub, a)).toBe(false);
    expect(canMoveInto(all, a, a)).toBe(false);
    expect(canMoveInto(all, a, sub)).toBe(false);
  });
});

describe('links', () => {
  it('reads Jira keys and links', () => {
    expect(parseJiraRef('snap-123')).toEqual({ key: 'SNAP-123', url: null });
    expect(parseJiraRef('https://x.atlassian.net/browse/SNAP-9')).toEqual({ key: 'SNAP-9', url: 'https://x.atlassian.net/browse/SNAP-9' });
    expect(parseJiraRef('not a ticket')).toBeNull();
  });

  it('makes valid links only', () => {
    expect(makeLink({ type: 'jira', key: 'snap-1' }, 'l')).toEqual({ id: 'l', type: 'jira', key: 'SNAP-1', url: null });
    expect(makeLink({ type: 'url', url: 'https://example.com/doc' }, 'l')).toMatchObject({ label: 'example.com' });
    expect(makeLink({ type: 'url', url: 'javascript:alert(1)' }, 'l')).toBeNull();
    expect(makeLink({ type: 'jira', key: 'nope' }, 'l')).toBeNull();
  });
});

describe('cleaning', () => {
  it('accepts only real dates', () => {
    expect(cleanDay('2026-12-09')).toBe('2026-12-09');
    expect(cleanDay('2026-02-30')).toBeNull();
    expect(cleanDay('tomorrow')).toBeNull();
  });

  it('drops broken items, and parents that are missing, tasks, or loops', () => {
    const items = normalizeItems([
      item('a', { kind: 'initiative' }),
      item('b', { parentId: 'a' }),
      item('c', { parentId: 'b' }),
      item('d', { parentId: 'gone' }),
      { id: 'x' },
      item('l1', { kind: 'initiative', parentId: 'l2' }),
      item('l2', { kind: 'initiative', parentId: 'l1' }),
    ]);
    const byId = Object.fromEntries(items.map((i) => [i.id, i.parentId]));
    expect(byId).toMatchObject({ b: 'a', c: null, d: null });
    expect(byId.l1 === null || byId.l2 === null).toBe(true);
    expect(items.some((i) => i.id === 'x')).toBe(false);
  });
});

describe('the tree', () => {
  const items = [
    item('shop', { kind: 'initiative' }),
    item('checkout', { kind: 'initiative', parentId: 'shop' }),
    item('t1', { parentId: 'shop', status: 'done', doneAt: '2026-12-08T00:00:00Z' }),
    item('t2', { parentId: 'checkout' }),
    item('t3', { parentId: 'checkout', status: 'dropped', doneAt: '2026-12-08T00:00:00Z' }),
  ];

  it('counts progress over tasks at any depth, leaving out dropped ones', () => {
    expect(progress(items, 'shop')).toEqual({ done: 1, total: 2 });
  });

  it('names the path above an item', () => {
    expect(pathOf(items, 't2').map((i) => i.id)).toEqual(['shop', 'checkout']);
  });

  it('moves among siblings only', () => {
    const list = [item('a'), item('x', { parentId: 'p' }), item('b'), item('c')];
    expect(moveAmongSiblings(list, 'c', -1).map((i) => i.id)).toEqual(['a', 'x', 'c', 'b']);
    expect(moveAmongSiblings(list, 'a', 1).map((i) => i.id)).toEqual(['x', 'b', 'a', 'c']);
  });
});

describe('the Tasks view', () => {
  it('groups by due day and keeps two weeks of done', () => {
    const s = taskSections(
      [
        item('overdue', { due: '2026-12-01' }),
        item('today', { due: '2026-12-09' }),
        item('later', { due: '2026-12-20' }),
        item('soon', { due: '2026-12-10' }),
        item('nodate'),
        item('init', { kind: 'initiative', due: '2026-12-01' }),
        item('recent', { status: 'done', doneAt: '2026-12-08T00:00:00Z' }),
        item('old', { status: 'done', doneAt: '2026-11-01T00:00:00Z' }),
        item('inner-due', { parentId: 'init', due: '2026-12-09' }),
        item('inner-later', { parentId: 'init', due: '2026-12-20' }),
        item('inner', { parentId: 'init' }),
        item('inner-flagged', { parentId: 'init', flag: { at: '', text: 'Reopened' } }),
        item('inner-done', { parentId: 'init', status: 'done', doneAt: '2026-12-08T00:00:00Z' }),
      ],
      NOW,
    );
    expect(s.due.map((i) => i.id)).toEqual(['overdue', 'today', 'inner-due']);
    expect(s.upcoming.map((i) => i.id)).toEqual(['soon', 'later']);
    expect(s.nodate.map((i) => i.id)).toEqual(['nodate', 'inner-flagged']);
    expect(s.done.map((i) => i.id)).toEqual(['recent']);
    expect(s.elsewhere).toBe(2);
  });

  it('labels due days', () => {
    expect(dueLabel('2026-12-06', NOW)).toBe('overdue 3 days');
    expect(dueLabel('2026-12-08', NOW)).toBe('overdue 1 day');
    expect(dueLabel('2026-12-09', NOW)).toBe('today');
    expect(dueLabel('2026-12-10', NOW)).toBe('tomorrow');
  });
});

describe('initiativeOrder', () => {
  const items = [
    item('old', { kind: 'initiative', updatedAt: '2026-11-01T00:00:00Z' }),
    item('busy', { kind: 'initiative', updatedAt: '2026-11-02T00:00:00Z' }),
    item('deep', { kind: 'initiative', parentId: 'busy', updatedAt: '2026-11-03T00:00:00Z' }),
    item('task', { parentId: 'deep', updatedAt: '2026-12-08T00:00:00Z' }),
    item('fresh', { kind: 'initiative', updatedAt: '2026-12-05T00:00:00Z' }),
    item('pin', { kind: 'initiative', pinnedFirst: true, updatedAt: '2026-10-01T00:00:00Z' }),
  ];
  it('counts activity anywhere underneath', () => {
    expect(lastActivity(items, 'busy')).toBe('2026-12-08T00:00:00Z');
    expect(lastActivity(items, 'old')).toBe('2026-11-01T00:00:00Z');
  });

  it('puts pinned first, then the most recently active', () => {
    const top = items.filter((i) => i.kind === 'initiative' && i.parentId === null);
    expect(initiativeOrder(items, top).map((i) => i.id)).toEqual(['pin', 'busy', 'fresh', 'old']);
  });
});

describe('initiative board', () => {
  it('puts a task in its column, leaving dropped ones out', () => {
    expect(boardColumn(item('a'))).toBe('todo');
    expect(boardColumn(item('a', { stage: 'blocked' }))).toBe('blocked');
    expect(boardColumn(item('a', { status: 'done', stage: 'doing' }))).toBe('done');
    expect(boardColumn(item('a', { status: 'dropped' }))).toBeNull();
  });

  it('moves a task: Done marks it done, another column sets its stage, reopening a done one', () => {
    expect(moveToColumn(item('a'), 'doing')).toEqual({ stage: 'doing' });
    expect(moveToColumn(item('a', { stage: 'doing' }), 'done')).toEqual({ status: 'done' });
    expect(moveToColumn(item('a', { status: 'done' }), 'blocked')).toEqual({ status: 'open', stage: 'blocked' });
    expect(moveToColumn(item('a', { stage: 'blocked' }), 'blocked')).toBeNull();
  });
});

describe('deriveKinds', () => {
  it('makes a folder a project at the top, an initiative while it holds a folder, else a thread', () => {
    const list = [
      item('p', { kind: 'thread', parentId: null }),
      item('a', { kind: 'thread', parentId: 'p' }),
      item('b', { kind: 'initiative', parentId: 'p' }),
      item('c', { kind: 'thread', parentId: 'a' }),
      item('task', { kind: 'task', parentId: 'b' }),
    ];
    const kinds = Object.fromEntries(deriveKinds(list).map((i) => [i.id, i.kind]));
    // A task inside doesn't make an initiative; a folder does.
    expect(kinds).toEqual({ p: 'project', a: 'initiative', b: 'thread', c: 'thread', task: 'task' });
    const same = item('x', { kind: 'project', parentId: null });
    expect(deriveKinds([same])[0]).toBe(same);
  });
});
