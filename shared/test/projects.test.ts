import { describe, expect, it } from 'vitest';
import type { Item } from '../items.ts';
import { folderChildren, LOOSE, projectFocus, projectList, projectsPlace } from '../projects.ts';

const item = (id: string, kind: Item['kind'], parentId: string | null = null, extra: Partial<Item> = {}) =>
  ({ id, kind, parentId, status: 'open', pinnedFirst: false, updatedAt: '2026-12-01T00:00:00Z', history: [], links: [], ...extra }) as Item;

const items = [item('p', 'project'), item('i', 'initiative', 'p'), item('t', 'thread', 'i'), item('stray', 'initiative'), item('done', 'project', null, { status: 'done' })];

describe('the Projects tab’s place', () => {
  it('reads the list, a project, an item in one, and the initiatives outside any', () => {
    expect(projectsPlace(items, undefined)).toEqual({ view: 'list' });
    expect(projectsPlace(items, 'p')).toMatchObject({ view: 'project', project: { id: 'p' }, target: null });
    expect(projectsPlace(items, 't')).toMatchObject({ view: 'project', project: { id: 'p' }, target: 't' });
    expect(projectsPlace(items, LOOSE)).toEqual({ view: 'project', project: null, target: null });
    expect(projectsPlace(items, 'nope')).toEqual({ view: 'list' });
  });

  it('opens an old board link as that initiative, selected', () => {
    expect(projectsPlace(items, 'board:i')).toMatchObject({ view: 'project', project: { id: 'p' }, target: 'i' });
  });

  it('finds where an item is shown, and lists open projects before finished ones', () => {
    expect(projectFocus(items, 't')).toBe('p');
    expect(projectFocus(items, 'stray')).toBe(LOOSE);
    expect(projectList(items).map((p) => p.id)).toEqual(['p', 'done']);
  });
});

describe('what a folder lists', () => {
  it('puts sub-initiatives first, by folder name, then threads as they stand', () => {
    const kids = [
      item('t2', 'thread', 'i', { path: 'p/i/b-thread' }),
      item('zi', 'initiative', 'i', { path: 'p/i/zebra' }),
      item('t1', 'thread', 'i', { path: 'p/i/a-thread' }),
      item('ai', 'initiative', 'i', { path: 'p/i/apple' }),
    ];
    expect(folderChildren([...items, ...kids], 'i').map((k) => k.id)).toEqual(['ai', 'zi', 't', 't2', 't1']);
  });
});
