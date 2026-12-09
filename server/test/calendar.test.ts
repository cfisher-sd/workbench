import { describe, expect, it } from 'vitest';
import type { CalendarState } from '../../shared/calendar.ts';
import { defaultSettings } from '../../shared/settings.ts';
import { CalendarService, calendarGreen } from '../src/calendar.ts';
import { NotConfiguredError, RetryLaterError } from '../src/google.ts';

const T = new Date(2026, 11, 9, 10, 0);

function service(load: () => Promise<{ items: never[] | CalendarState['items']; calendarName: string }>) {
  const states: CalendarState[] = [];
  const s = new CalendarService({ load, settings: defaultSettings, onChange: (c) => states.push(c), now: () => T });
  return { s, states };
}

describe('CalendarService', () => {
  it('shows labelled sample data until Google is set up, and never offers it as live', async () => {
    const { s } = service(async () => {
      throw new NotConfiguredError('Sign in');
    });
    await s.refresh();
    expect(s.get().kind).toBe('sample');
    expect(s.get().items.length).toBeGreaterThan(0);
    expect(s.live()).toEqual([]);
  });

  it('goes live after a good fetch, and keeps the items when a later one fails', async () => {
    let fail = false;
    const item = { id: 'a', title: 'A', start: T.toISOString(), end: T.toISOString(), allDay: false };
    const { s } = service(async () => {
      if (fail) throw new RetryLaterError('Wait', T.getTime() + 60_000);
      return { items: [item], calendarName: 'me@example.com' };
    });
    await s.refresh();
    expect(s.get()).toMatchObject({ kind: 'live', calendarName: 'me@example.com', error: null });
    fail = true;
    await s.refresh();
    expect(s.get().items).toEqual([item]);
    expect(s.get().error).toBe('Wait');
    expect(s.get().retryAt).not.toBeNull();
  });
});

describe('calendar light', () => {
  it('lights for accepted meetings starting within 15 minutes', () => {
    const at = (min: number) => new Date(T.getTime() + min * 60_000).toISOString();
    const items = [
      { id: 'soon', title: 'Soon', start: at(12), end: at(40), allDay: false, responseStatus: 'accepted' as const },
      { id: 'later', title: 'Later', start: at(30), end: at(60), allDay: false, responseStatus: 'accepted' as const },
      { id: 'maybe', title: 'Maybe', start: at(5), end: at(60), allDay: false, responseStatus: 'tentative' as const },
    ];
    expect(calendarGreen(items, T.getTime()).map((g) => g.text)).toEqual(['Soon in 12 min']);
  });
});
