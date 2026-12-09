import type { Meeting } from '../../shared/meetings.ts';

/** Made-up meetings around `now`, shown (labelled) until Google is set up. They never warn. */
export function sampleMeetings(now: Date): Meeting[] {
  const day = (offset: number, h: number, m = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    d.setHours(h, m, 0, 0);
    return d.toISOString();
  };
  const midnight = (offset: number) => day(offset, 0);
  const soon = new Date(now.getTime() + 25 * 60_000);
  soon.setSeconds(0, 0);
  const meetings: Meeting[] = [
    { id: 's-standup', title: 'Team standup', start: day(0, 9, 30), end: day(0, 9, 45), allDay: false, responseStatus: 'accepted', joinUrl: 'https://meet.google.com/aaa-bbbb-ccc' },
    { id: 's-focus', title: 'Focus time', start: day(0, 10), end: day(0, 12), allDay: false, responseStatus: 'accepted', eventType: 'focusTime' },
    { id: 's-lunch', title: 'Lunch', start: day(0, 12), end: day(0, 13), allDay: false, responseStatus: 'accepted' },
    { id: 's-soon', title: 'Design review', start: soon.toISOString(), end: new Date(soon.getTime() + 30 * 60_000).toISOString(), allDay: false, responseStatus: 'accepted', joinUrl: 'https://meet.google.com/ddd-eeee-fff', attendeeCount: 6 },
    { id: 's-maybe', title: 'Guild sync', start: day(0, 15), end: day(0, 15, 30), allDay: false, responseStatus: 'tentative', location: 'Room 3' },
    { id: 's-declined', title: 'All-hands rehearsal', start: day(0, 16), end: day(0, 17), allDay: false, responseStatus: 'declined' },
    { id: 's-allday', title: 'Release week', start: midnight(1), end: midnight(2), allDay: true, responseStatus: 'accepted' },
    { id: 's-1on1', title: '1:1', start: day(1, 11), end: day(1, 11, 30), allDay: false, responseStatus: 'accepted', joinUrl: 'https://meet.google.com/ggg-hhhh-iii' },
    { id: 's-planning', title: 'Sprint planning', start: day(2, 10), end: day(2, 11, 30), allDay: false, responseStatus: 'needsAction', attendeeCount: 9 },
    { id: 's-retro', title: 'Retro', start: day(4, 14), end: day(4, 15), allDay: false, responseStatus: 'accepted' },
  ];
  return meetings.sort((a, b) => a.start.localeCompare(b.start));
}
