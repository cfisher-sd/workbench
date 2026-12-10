import { describe, expect, it } from 'vitest';
import type { Session } from '../agents.ts';
import { briefingPrompt, dailyDue, dayTitle } from '../assistant.ts';
import { normalizeReviews, repoSlug, reviewPrompt } from '../reviews.ts';

// Wednesday 9 December 2026, local time.
const at = (h: number, m = 0, day = 9) => new Date(2026, 11, day, h, m);

describe('day thread', () => {
  it('starts on weekdays at or after the time, when on', () => {
    const a = { daily: true, dailyAt: '08:30' };
    expect(dailyDue(at(8, 29), a)).toBe(false);
    expect(dailyDue(at(8, 30), a)).toBe(true);
    expect(dailyDue(at(15), a)).toBe(true);
    expect(dailyDue(at(9, 0, 12), a)).toBe(false); // Saturday
    expect(dailyDue(at(9), { ...a, daily: false })).toBe(false);
    expect(dayTitle(at(9))).toBe('Today: Wednesday 9 December');
  });

  it('briefs from meetings, due tasks, tickets, sessions and reviews', () => {
    const iso = (h: number, m = 0) => at(h, m).toISOString();
    const session = { kind: 'agent', title: 'Fix prices', branch: 'cfish/fix', status: 'ready', activity: 'needs-you', activityNote: 'Approve Bash', terminal: true, pr: { number: 7, state: 'MERGED', draft: false } } as unknown as Session;
    const text = briefingPrompt(
      {
        now: at(8, 30),
        calendarLive: true,
        meetings: [
          { id: '2', title: 'Planning', start: iso(13), end: iso(14), allDay: false, responseStatus: 'needsAction' },
          { id: '1', title: 'Standup', start: iso(9, 30), end: iso(9, 45), allDay: false, responseStatus: 'accepted' },
          { id: '3', title: 'Skipped', start: iso(11), end: iso(12), allDay: false, responseStatus: 'declined' },
        ],
        due: [{ title: 'Write the doc', due: '2026-12-08', kind: 'task' }],
        flagged: [{ title: 'Shop', flag: { at: '', text: 'Reopened in Jira' } }],
        inbox: [{ key: 'SNAP-1', summary: 'Crash', status: 'To Do' }],
        sessions: [session],
        reviews: [{ url: 'https://github.com/o/r/pull/3', number: 3, title: 'Add X', repo: 'o/r', author: 'pat', updatedAt: '', draft: false }],
      },
      '/dev',
    );
    expect(text).toContain('Wednesday 9 December');
    expect(text.indexOf('09:30–09:45 Standup')).toBeLessThan(text.indexOf('13:00–14:00 Planning (not answered yet)'));
    expect(text).not.toContain('Skipped');
    expect(text).toContain('- Write the doc (due 2026-12-08)');
    expect(text).toContain('- Shop: Reopened in Jira');
    expect(text).toContain('- SNAP-1: Crash [To Do]');
    expect(text).toContain('needs me: Approve Bash; PR #7 merged, ready to finish');
    expect(text).toContain('o/r#3 “Add X” by pat');
    expect(text).toContain('under 15 lines');
  });

  it('says so when the calendar isn’t connected', () => {
    const text = briefingPrompt({ now: at(9), calendarLive: false, meetings: [], due: [], flagged: [], inbox: [], sessions: [], reviews: [] }, '/dev');
    expect(text).toContain('(calendar not connected)');
    expect(text).not.toContain('Agent sessions:');
  });
});

describe('reviews', () => {
  it('keeps only GitHub pull requests, newest first', () => {
    const list = normalizeReviews([
      { url: 'https://github.com/o/r/pull/1', number: 1, title: 'Old', repository: { nameWithOwner: 'o/r' }, author: { login: 'a' }, updatedAt: '2026-01-01', isDraft: true },
      { url: 'https://evil.example/pull/2', number: 2, repository: { nameWithOwner: 'o/r' } },
      { url: 'https://github.com/o/r/pull/3', number: 3, title: 'New', repository: { nameWithOwner: 'o/r' }, author: { login: 'b' }, updatedAt: '2026-02-01' },
    ]);
    expect(list.map((r) => r.number)).toEqual([3, 1]);
    expect(list[1]!.draft).toBe(true);
    expect(normalizeReviews('nope')).toEqual([]);
  });

  it('reads repo slugs from remotes', () => {
    expect(repoSlug('https://github.com/seconddinner/cube.git')).toBe('seconddinner/cube');
    expect(repoSlug('git@github.com:seconddinner/cube.git')).toBe('seconddinner/cube');
    expect(repoSlug('https://github.com/o/r')).toBe('o/r');
    expect(repoSlug('/local/path')).toBeNull();
  });

  it('asks Claude to read with gh and post nothing', () => {
    const p = reviewPrompt({ url: 'https://github.com/o/r/pull/3', number: 3, title: 'Add X', repo: 'o/r', author: 'pat', updatedAt: '', draft: false }, true);
    expect(p).toContain('gh pr diff https://github.com/o/r/pull/3');
    expect(p).toContain('don’t check out branches');
    expect(p).toContain('Don’t approve, request changes or post comments');
  });
});
