import { describe, expect, it } from 'vitest';
import type { Session } from '../agents.ts';
import { normalizeItems } from '../items.ts';
import { planFrom, planPrompt, planSources, splitOldSlack, type PlanInput } from '../plan.ts';

const at = '2026-12-10T10:00:00.000Z';
const now = new Date(2026, 11, 10, 9, 0);
const items = normalizeItems([
  { id: 'later', kind: 'task', title: 'Someday', createdAt: at },
  { id: 'due', kind: 'task', title: 'Due today', due: '2026-12-10', createdAt: at },
  { id: 'flag', kind: 'task', title: 'Reopened', flag: { at, text: 'Reopened in Jira' }, createdAt: at },
  { id: 'done', kind: 'task', title: 'Finished', status: 'done', createdAt: at },
  // An initiative: a folder inside a project, holding another.
  { id: 'proj', kind: 'project', title: 'Proj', createdAt: at },
  { id: 'init', kind: 'initiative', title: 'Big thing', parentId: 'proj', createdAt: at },
  { id: 'thr', kind: 'thread', title: 'A thread', parentId: 'init', createdAt: at },
]);
const session = { id: 's1', kind: 'agent', title: 'Fix login', branch: 't/fix', status: 'ready', activity: 'needs-you', activityNote: 'Approve a command', terminal: true, pr: null } as unknown as Session;
const input: PlanInput = {
  now,
  calendarLive: true,
  meetings: [
    { id: 'm1', title: 'Standup', start: new Date(2026, 11, 10, 10).toISOString(), end: new Date(2026, 11, 10, 10, 15).toISOString(), allDay: false, joinUrl: 'https://meet.example/x' },
    { id: 'm2', title: 'Declined', start: at, end: at, allDay: false, responseStatus: 'declined' },
  ],
  items,
  tickets: [{ key: 'SNAP-1', summary: 'Crash', status: 'To Do', category: 'new', issueType: 'Bug', level: 0, parent: null, assignee: 'me', mine: true, updated: at, url: 'https://x.atlassian.net/browse/SNAP-1' }],
  inbox: ['SNAP-1'],
  sessions: [session],
  reviews: [],
  slack: null,
};

describe('Plan my day', () => {
  it('lists what Claude may point at: flagged and due first, declined meetings and done tasks left out', () => {
    const s = planSources(input);
    expect(s.map((x) => x.ref)).toEqual(['meeting:m1', 'task:flag', 'task:due', 'task:later', 'jira:SNAP-1', 'session:s1']);
    expect(s[0]).toMatchObject({ detail: '10:00–10:15', url: 'https://meet.example/x' });
    expect(s.find((x) => x.ref === 'jira:SNAP-1')!.detail).toBe('Bug, To Do, new to me (not on a task yet)');
    expect(s.find((x) => x.ref === 'session:s1')!.detail).toBe('agent on t/fix: needs me: Approve a command');
    const prompt = planPrompt(input, s);
    expect(prompt).toContain('Slack: not connected');
    expect(prompt).toContain('- init: Big thing');
    expect(prompt).toContain('Change nothing');
  });

  it('keeps only known refs, once each, and sane times', () => {
    const sources = planSources(input);
    const p = planFrom(
      {
        summary: '  Busy   day ',
        attention: [
          { ref: 'task:due', why: 'due', action: 'do it', when: 'now' },
          { ref: 'task:nope', why: '', action: '', when: 'now' },
          { ref: 'task:due', why: 'dup', action: '', when: 'today' },
          { ref: 'jira:SNAP-1', why: 'new', action: 'triage', when: 'whenever' },
        ],
        schedule: [
          { start: '10:00', end: '10:15', label: 'Standup', ref: 'meeting:m1' },
          { start: '09:00', end: '09:00', label: 'zero length' },
          { start: '9:00', end: '10:00', label: 'bad time' },
          { start: '08:00', end: '09:00', label: 'Early', ref: 'made:up' },
        ],
        newTasks: [{ title: 'x' }],
      },
      sources,
      '2026-12-10',
    );
    expect(p.summary).toBe('Busy day');
    expect(p.attention.map((e) => [e.source.ref, e.when])).toEqual([
      ['task:due', 'now'],
      ['jira:SNAP-1', 'today'],
    ]);
    expect(p.schedule).toEqual([
      { start: '08:00', end: '09:00', label: 'Early', ref: null },
      { start: '10:00', end: '10:15', label: 'Standup', ref: 'meeting:m1' },
    ]);
    expect(p.newTasks).toHaveLength(1);
    expect(planFrom(null, sources, 'd')).toMatchObject({ summary: '', attention: [], schedule: [], newTasks: [] });
  });
});

describe('Today tags', () => {
  it('scores what you tagged higher, says when it carried over, and keeps tagged tasks past the cap', () => {
    const many = normalizeItems([...Array.from({ length: 90 }, (_, n) => ({ id: `t${n}`, kind: 'task', title: `Task ${n}`, due: '2026-12-01', createdAt: at })), { id: 'mine', kind: 'task', title: 'Mine', createdAt: at }]);
    const s = planSources({ ...input, items: many, tags: [{ ref: 'task:mine', day: '2026-12-08' }, { ref: 'jira:SNAP-1', day: '2026-12-10' }] });
    const mine = s.find((x) => x.ref === 'task:mine')!;
    expect(mine.score.parts).toContainEqual({ label: 'you tagged it for 2026-12-08, carried over', points: 25 });
    expect(s.find((x) => x.ref === 'jira:SNAP-1')!.score.parts).toContainEqual({ label: 'you tagged it for today', points: 25 });
    expect(s.filter((x) => x.kind === 'task')).toHaveLength(80);
  });

  it('adds what you tagged that Claude left out', () => {
    const sources = planSources(input);
    const plan = planFrom({ summary: '', attention: [{ ref: 'task:due', why: 'w', action: 'a', when: 'now' }], schedule: [] }, sources, '2026-12-10', [{ ref: 'task:due', day: '2026-12-10' }, { ref: 'jira:SNAP-1', day: '2026-12-09' }, { ref: 'task:gone', day: '2026-12-10' }]);
    expect(plan.attention.map((e) => [e.source.ref, e.tagged, e.added ?? false])).toEqual(
      expect.arrayContaining([
        ['task:due', '2026-12-10', false],
        ['jira:SNAP-1', '2026-12-09', true],
      ]),
    );
    expect(plan.attention).toHaveLength(2);
  });
});

describe('Slack on the plan', () => {
  it('titles a message by who and where, keeps its words apart, and still tells Claude them', () => {
    const slack = [{ id: 'dm:D1:1', kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'Can you   look at\nthe deploy?', at, permalink: 'https://x.slack.com/archives/D1/p1765360800000100', handled: null }] as never;
    const s = planSources({ ...input, slack }).find((x) => x.kind === 'slack')!;
    expect([s.title, s.quote]).toEqual(['Sam', 'Can you look at the deploy?']);
    expect(planPrompt({ ...input, slack }, [s])).toContain('- [slack:dm:D1:1] Sam: “Can you look at the deploy?” (a DM to me, ');
  });
});

describe('splitOldSlack', () => {
  it('splits a saved Slack title into who and words, and leaves the rest', () => {
    const src = (kind: string, title: string) => ({ ref: `${kind}:1`, kind, title, detail: '', url: null, id: null, score: { total: 0, parts: [] } }) as never;
    const plan = { day: '2026-12-10', summary: '', schedule: [], proposalId: null, attention: [
      { source: src('slack', 'Sam in #deploys: “Is it out? “soon”, he said”'), why: '', action: '', when: 'now' },
      { source: src('slack', 'DM from Pat: “Lunch?”'), why: '', action: '', when: 'now' },
      { source: { ref: 'slack:2', kind: 'slack', title: 'DM from Lee', quote: 'Hi', detail: '', url: null, id: null, score: { total: 0, parts: [] } }, why: '', action: '', when: 'now' },
      { source: src('task', 'Fix: “quotes”'), why: '', action: '', when: 'now' },
    ] } as never;
    const out = splitOldSlack(plan);
    expect(out.attention.map((e) => [e.source.title, e.source.quote])).toEqual([['Sam in #deploys', 'Is it out? “soon”, he said'], ['Pat', 'Lunch?'], ['Lee', 'Hi'], ['Fix: “quotes”', undefined]]);
  });
});
