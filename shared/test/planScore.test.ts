import { describe, expect, it } from 'vitest';
import type { Session } from '../agents.ts';
import type { Item } from '../items.ts';
import type { JiraTicket } from '../jira.ts';
import type { Meeting } from '../meetings.ts';
import { adjusted, daysUntil, Scorer, scoreLine } from '../planScore.ts';

const NOW = new Date('2026-12-10T17:00:00Z');
const DAY = '2026-12-10';
const OLD = '2026-11-01T00:00:00Z';

const item = (p: Partial<Item>): Item => ({
  id: 'x', kind: 'task', title: 'T', notes: '', status: 'open', parentId: null, due: null, links: [], closedBy: null, pinned: false, importance: null, pinnedFirst: false, stage: 'todo', lifecycle: null, path: null, files: [], taskList: [],
  createdAt: OLD, updatedAt: OLD, doneAt: null, history: [], titleSource: null, flag: null, ...p,
});
const ticket = (p: Partial<JiraTicket>): JiraTicket => ({
  key: 'SNAP-1', summary: 's', status: 'To Do', category: 'new', issueType: 'Story', level: 0, parent: null, assignee: null, mine: true, updated: OLD, url: 'u', priority: null, due: null, ...p,
});
const meeting = (p: Partial<Meeting>): Meeting => ({ id: 'm', title: 'Sync', start: '2026-12-10T18:00:00Z', end: '2026-12-10T18:30:00Z', allDay: false, ...p });

describe('daysUntil', () => {
  it('counts whole days, negative when past', () => {
    expect(daysUntil(DAY, '2026-12-10')).toBe(0);
    expect(daysUntil(DAY, '2026-12-08')).toBe(-2);
    expect(daysUntil(DAY, '2027-01-01')).toBe(22);
  });
});

describe('Scorer', () => {
  const init = item({ id: 'i', kind: 'initiative', title: 'Draft swap', importance: 3, due: '2026-12-15' });
  const low = item({ id: 'l', kind: 'initiative', title: 'Someday', importance: 1 });

  it('scores a task from its initiative, its tickets, its flag, recency and meetings', () => {
    const t = item({
      id: 't', parentId: 'i', due: '2026-12-12', updatedAt: '2026-12-10T10:00:00Z', flag: { at: OLD, text: 'Reopened in Jira' },
      links: [{ id: 'k', type: 'jira', key: 'SNAP-7', url: null }],
    });
    const s = new Scorer({ now: NOW, day: DAY, items: [init, t], tickets: [ticket({ key: 'SNAP-7', priority: 'High', category: 'indeterminate', status: 'In Progress', due: '2026-12-09' })], meetings: [meeting({ title: 'SNAP-7 triage' })] });
    const score = s.task(t);
    expect(score.parts).toEqual([
      { label: '“Draft swap”: high importance', points: 20 },
      { label: 'initiative target 2026-12-15', points: 5 },
      { label: 'SNAP-7 overdue 1 day', points: 30 },
      { label: 'SNAP-7 priority High', points: 10 },
      { label: 'SNAP-7 in progress (In Progress)', points: 8 },
      { label: 'flagged: Reopened in Jira', points: 15 },
      { label: 'activity in the last day', points: 8 },
      { label: 'on today’s meeting “SNAP-7 triage”', points: 10 },
    ]);
    // Capped at 100.
    expect(score.total).toBe(100);
  });

  it('scores work under a pinned initiative higher', () => {
    const pinned = item({ id: 'p', kind: 'initiative', title: 'Pinned one', importance: 1, pinnedFirst: true });
    const s = new Scorer({ now: NOW, day: DAY, items: [pinned], tickets: [], meetings: [] });
    expect(s.task(item({ parentId: 'p' })).parts).toEqual([{ label: '“Pinned one” is pinned', points: 10 }]);
  });

  it('counts an unset importance as medium, and a low one as nothing', () => {
    const s = new Scorer({ now: NOW, day: DAY, items: [item({ id: 'i', kind: 'initiative', title: 'Plain' }), low], tickets: [], meetings: [] });
    expect(s.task(item({ parentId: 'i' })).parts).toEqual([{ label: '“Plain”: medium importance (not set)', points: 10 }]);
    expect(s.task(item({ parentId: 'l' }))).toEqual({ total: 0, parts: [] });
  });

  it('finds a ticket’s initiative through the item that links it', () => {
    const t = item({ id: 't', parentId: 'i', links: [{ id: 'k', type: 'jira', key: 'SNAP-2', url: null }] });
    const s = new Scorer({ now: NOW, day: DAY, items: [init, t], tickets: [], meetings: [] });
    const score = s.ticket(ticket({ key: 'SNAP-2', priority: 'Highest', due: DAY, updated: '2026-12-08T17:00:00Z' }));
    expect(scoreLine(score)).toBe('“Draft swap”: high importance +20, initiative target 2026-12-15 +5, SNAP-2 due today +25, SNAP-2 priority Highest +15, Jira update in the last 3 days +4');
    expect(score.total).toBe(69);
  });

  it('scores who is waiting: sessions, reviews, Slack', () => {
    const s = new Scorer({ now: NOW, day: DAY, items: [], tickets: [], meetings: [] });
    const session = { itemId: null, activity: 'needs-you', activityNote: 'Allow Bash?', activityAt: OLD, updatedAt: OLD } as unknown as Session;
    expect(s.session(session).parts).toEqual([{ label: 'waiting on you: Allow Bash?', points: 20 }]);
    expect(s.review({ url: 'u', number: 1, title: 't', repo: 'o/r', author: 'pat', updatedAt: OLD, draft: true }).total).toBe(8);
    const dm = s.slack({ kind: 'dm', author: 'Sam', at: '2026-12-10T16:00:00Z' } as never);
    expect(scoreLine(dm)).toBe('Sam DMed you, not answered +15, message in the last day +8');
  });

  it('scores meetings by how soon they start', () => {
    const s = new Scorer({ now: NOW, day: DAY, items: [], tickets: [], meetings: [] });
    expect(scoreLine(s.meeting(meeting({ responseStatus: 'needsAction' })))).toBe('starts in 1 h 0 min +20, invite not answered +5');
    expect(s.meeting(meeting({ start: '2026-12-10T16:50:00Z' })).parts[0]!.label).toBe('happening now');
    expect(s.meeting(meeting({ start: '2026-12-10T21:00:00Z', end: '2026-12-10T22:00:00Z' })).total).toBe(10);
    expect(s.meeting(meeting({ start: '2026-12-10T15:00:00Z', end: '2026-12-10T16:00:00Z' })).total).toBe(0);
  });
});

describe('adjusted', () => {
  const base = { total: 40, parts: [{ label: 'due today', points: 40 }] };
  it('adds Claude’s nudge only with a reason, within ±20', () => {
    expect(adjusted(base, 50, 'Sam says it blocks the release')).toEqual({ total: 60, parts: [...base.parts, { label: 'Claude: Sam says it blocks the release', points: 20 }] });
    expect(adjusted(base, -10, ' no longer needed ').total).toBe(30);
    expect(adjusted(base, 10, '')).toBe(base);
    expect(adjusted(base, 'x', 'why')).toBe(base);
  });
});
