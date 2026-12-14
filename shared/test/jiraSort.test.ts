import { describe, expect, it } from 'vitest';
import type { Item } from '../items.ts';
import type { JiraTicket } from '../jira.ts';
import { suggestPlacements } from '../jiraSort.ts';

function t(key: string, level: number, parent: string | null = null, extra: Partial<JiraTicket> = {}): JiraTicket {
  const issueType = level < 0 ? 'Sub-task' : level === 0 ? 'Story' : level === 1 ? 'Epic' : 'Initiative';
  return { key, summary: `${key} summary`, status: 'To Do', category: 'new', issueType, level, parent, assignee: 'Me', mine: true, updated: '2026-12-08T00:00:00Z', url: `https://x/browse/${key}`, ...extra };
}

function item(id: string, kind: 'task' | 'initiative', keys: string[], extra: Partial<Item> = {}): Item {
  return {
    id, kind, title: id, notes: '', status: 'open', parentId: null, due: null,
    links: keys.map((key, n) => ({ id: `${id}-${n}`, type: 'jira' as const, key, url: null })),
    closedBy: null, importance: null, pinnedFirst: false, reached: null, stage: 'todo', workItem: false, path: null, files: [], taskList: [], artifacts: [], fileInfo: {}, createdAt: '', updatedAt: '', doneAt: null, history: [], titleSource: null, flag: null, setup: null, ...extra,
  };
}

const map = (...ts: JiraTicket[]) => Object.fromEntries(ts.map((x) => [x.key, x]));
const place = (inbox: string[], tickets: Record<string, JiraTicket>, items: Item[]) => Object.fromEntries(suggestPlacements(inbox, tickets, items).map((s) => [s.key, s.placement]));

describe('suggestPlacements', () => {
  it('puts a story under the initiative that holds its epic, even two levels up', () => {
    const tickets = map(t('I-1', 2), t('E-1', 1, 'I-1'), t('S-1', 0, 'E-1'), t('S-2', -1, 'S-1'));
    const shop = item('shop', 'initiative', ['I-1']);
    expect(place(['S-1', 'E-1'], tickets, [shop])).toEqual({
      'S-1': { type: 'under', parentId: 'shop' },
      'E-1': { type: 'initiative', parentId: 'shop' },
    });
  });

  it('adds a sub-task to the task that holds its parent', () => {
    const tickets = map(t('S-1', 0), t('S-2', -1, 'S-1'));
    const s = suggestPlacements(['S-2'], tickets, [item('fix', 'task', ['S-1'])])[0]!;
    expect(s.placement).toEqual({ type: 'join', itemId: 'fix' });
    expect(s.reason).toBe('Its parent S-1 is on “fix”');
  });

  it('prefers an open initiative over a task, and skips closed items', () => {
    const tickets = map(t('E-1', 1), t('S-1', 0, 'E-1'));
    expect(place(['S-1'], tickets, [item('a', 'task', ['E-1']), item('b', 'initiative', ['E-1'])])['S-1']).toEqual({ type: 'under', parentId: 'b' });
    expect(place(['S-1'], tickets, [item('b', 'initiative', ['E-1'], { status: 'done' })])['S-1']).toEqual({ type: 'task' });
  });

  it('files a sub-task with its parent when both are new', () => {
    const tickets = map(t('S-1', 0), t('S-2', -1, 'S-1'));
    expect(place(['S-1', 'S-2'], tickets, [])).toEqual({ 'S-1': { type: 'task' }, 'S-2': { type: 'withTicket', ticket: 'S-1' } });
  });

  it('groups new tickets under an epic no item holds, once there are two', () => {
    const tickets = map(t('E-1', 1), t('S-1', 0, 'E-1'), t('S-2', 0, 'E-1'), t('E-2', 1), t('S-3', 0, 'E-2'));
    expect(place(['S-1', 'S-2', 'S-3'], tickets, [])).toEqual({
      'S-1': { type: 'group', epic: 'E-1' },
      'S-2': { type: 'group', epic: 'E-1' },
      'S-3': { type: 'task' },
    });
  });

  it('makes a new epic an initiative and groups its new stories under it', () => {
    const tickets = map(t('E-1', 1), t('S-1', 0, 'E-1'));
    expect(place(['E-1', 'S-1'], tickets, [])).toEqual({ 'E-1': { type: 'initiative', parentId: null }, 'S-1': { type: 'group', epic: 'E-1' } });
  });

  it('survives a parent loop', () => {
    const tickets = map(t('A-1', 0, 'A-2'), t('A-2', 0, 'A-1'));
    expect(place(['A-1'], tickets, [])).toEqual({ 'A-1': { type: 'task' } });
  });
});
