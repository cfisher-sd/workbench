import { describe, expect, it } from 'vitest';
import { bannerState, dueWarnings, findJoinUrl, formatCountdown, isQuiet, isWatchable, keyStart, nextUp, onAir, warningKey, type Meeting } from '../meetings.ts';

const MIN = 60_000;
const T = Date.parse('2026-12-09T18:00:00Z');
const cfg = { firstWarningMinutes: 10, finalWarningMinutes: 2 };
const noAlerts = { dismissed: [], snoozed: {} };

function m(id: string, startMin: number, durMin = 30, extra: Partial<Meeting> = {}): Meeting {
  return { id, title: id, start: new Date(T + startMin * MIN).toISOString(), end: new Date(T + (startMin + durMin) * MIN).toISOString(), allDay: false, responseStatus: 'accepted', ...extra };
}

describe('which meetings warn', () => {
  it('only accepted, timed meetings', () => {
    expect(isWatchable(m('a', 5))).toBe(true);
    expect(isWatchable(m('b', 5, 30, { responseStatus: 'tentative' }))).toBe(false);
    expect(isWatchable(m('c', 5, 30, { responseStatus: undefined }))).toBe(false);
    expect(isWatchable(m('d', 5, 30, { allDay: true }))).toBe(false);
  });
});

describe('dueWarnings', () => {
  it('fires the first warning 10 minutes out and the final at 2', () => {
    const meeting = m('a', 9);
    expect(dueWarnings([meeting], T, cfg, new Set()).due.map((w) => w.level)).toEqual(['first']);
    const late = dueWarnings([meeting], T + 8 * MIN, cfg, new Set([warningKey(meeting, 'first')]));
    expect(late.due.map((w) => w.level)).toEqual(['final']);
  });

  it('gives a meeting first seen inside 2 minutes only the final, and suppresses the stale first', () => {
    const r = dueWarnings([m('a', 1)], T, cfg, new Set());
    expect(r.due.map((w) => w.level)).toEqual(['final']);
    expect(r.suppressed).toEqual([warningKey(m('a', 1), 'first')]);
  });

  it('never fires once a meeting has started, or twice', () => {
    expect(dueWarnings([m('a', -1)], T, cfg, new Set()).due).toEqual([]);
    expect(dueWarnings([m('a', 5)], T, cfg, new Set([warningKey(m('a', 5), 'first')])).due).toEqual([]);
  });
});

describe('bannerState', () => {
  it('moves from first to final to on now, then goes', () => {
    const meeting = m('a', 5);
    expect(bannerState([meeting], T, cfg, noAlerts)?.level).toBe('first');
    expect(bannerState([meeting], T + 4 * MIN, cfg, noAlerts)?.level).toBe('final');
    expect(bannerState([meeting], T + 6 * MIN, cfg, noAlerts)?.level).toBe('live');
    expect(bannerState([meeting], T + 11 * MIN, cfg, noAlerts)).toBeNull();
  });

  it('respects dismissals per level, and snoozes', () => {
    const meeting = m('a', 5);
    const first = warningKey(meeting, 'first');
    expect(bannerState([meeting], T, cfg, { dismissed: [first], snoozed: {} })).toBeNull();
    expect(bannerState([meeting], T + 4 * MIN, cfg, { dismissed: [first], snoozed: {} })?.level).toBe('final');
    expect(bannerState([meeting], T, cfg, { dismissed: [], snoozed: { [`a@${meeting.start}`]: T + MIN } })).toBeNull();
  });

  it('shows the earliest of two', () => {
    expect(bannerState([m('later', 8), m('sooner', 4)], T, cfg, noAlerts)?.meeting.id).toBe('sooner');
  });
});

describe('quiet meetings', () => {
  it('is quiet outside work hours when asked, and during out of office', () => {
    const night = { ...m('n', 0), start: new Date(2026, 11, 9, 21, 0).toISOString() };
    const day = { ...m('d', 0), start: new Date(2026, 11, 9, 10, 0).toISOString() };
    expect(isQuiet(night, [], true)).toBe(true);
    expect(isQuiet(night, [], false)).toBe(false);
    expect(isQuiet(day, [], true)).toBe(false);
    const ooo: Meeting = { ...day, id: 'ooo', start: new Date(2026, 11, 9, 9, 0).toISOString(), end: new Date(2026, 11, 9, 17, 0).toISOString(), eventType: 'outOfOffice' };
    expect(isQuiet(day, [ooo], true)).toBe(true);
  });
});

describe('helpers', () => {
  it('finds on now and next up', () => {
    const items = [m('past', -60), m('now', -5), m('next', 20), m('later', 90)];
    expect(onAir(items, T).map((x) => x.id)).toEqual(['now']);
    expect(nextUp(items, T)?.id).toBe('next');
  });

  it('reads the start out of keys with @ in the id', () => {
    expect(keyStart('abc@google.com@2026-12-09T18:00:00.000Z#final')).toBe(T);
    expect(keyStart('abc@google.com@2026-12-09T18:00:00.000Z')).toBe(T);
    expect(keyStart('nonsense')).toBeNaN();
  });

  it('finds join links and formats countdowns', () => {
    expect(findJoinUrl(undefined, 'Join: https://us02web.zoom.us/j/123?pwd=x now')).toBe('https://us02web.zoom.us/j/123?pwd=x');
    expect(formatCountdown(9 * MIN + 5000)).toBe('9:05');
    expect(formatCountdown(-130_000)).toBe('+2:10');
    expect(formatCountdown(65 * MIN)).toBe('1h 05m');
  });
});
