import { useState } from 'react';
import type { CalendarState } from '../../../shared/calendar.ts';
import { RESPONSE_LABELS, type Meeting } from '../../../shared/meetings.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago, dayLabel, startOfDay, timeOf } from '../time.ts';
import { useNow } from '../useNow.ts';

const DAYS = 8;

function overlapsDay(m: Meeting, from: number, to: number): boolean {
  return Date.parse(m.start) < to && Date.parse(m.end) > from;
}

/** Today and the next 7 days, as an agenda. */
export function CalendarView({ calendar }: { calendar: CalendarState }) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState(false);
  const today = startOfDay(new Date(now));
  const days = Array.from({ length: DAYS }, (_, i) => startOfDay(today, i));

  return (
    <section className="page">
      <div className="page-head">
        <h1>Calendar</h1>
        <div className="source">
          {calendar.kind === 'live' ? (
            <span className="muted">
              {calendar.calendarName ?? 'Google Calendar'}
              {calendar.fetchedAt && <> · updated {ago(calendar.fetchedAt, now)}</>}
            </span>
          ) : (
            <span className="pill sample">Sample data</span>
          )}
          <button
            type="button"
            className="btn small"
            disabled={busy || calendar.refreshing}
            onClick={async () => {
              setBusy(true);
              await api.refreshCalendar().catch(() => {});
              setBusy(false);
            }}
          >
            {busy || calendar.refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>
      {calendar.kind === 'sample' && (
        <div className="card notice">
          These meetings are made up, and they never warn. Connect Google Calendar to see yours.{' '}
          <button type="button" className="link-btn inline" onClick={() => go({ kind: 'settings', section: 'integrations' })}>
            Settings → Integrations
          </button>
        </div>
      )}
      {calendar.error && <p className="error">{calendar.error}</p>}
      {days.map((day, i) => {
        const from = day.getTime();
        const to = startOfDay(day, 1).getTime();
        const items = calendar.items.filter((m) => overlapsDay(m, from, to));
        const allDay = items.filter((m) => m.allDay);
        const timed = items.filter((m) => !m.allDay);
        return (
          <div key={from} className="day">
            <h2 className="day-head">
              {i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : day.toLocaleDateString([], { weekday: 'long' })}
              <span className="muted"> · {dayLabel(day)}</span>
            </h2>
            {allDay.length > 0 && (
              <div className="all-day">
                {allDay.map((m) => (
                  <span key={m.id} className="pill">
                    {m.title}
                  </span>
                ))}
              </div>
            )}
            {timed.length === 0 ? (
              <p className="muted empty-day">No meetings.</p>
            ) : (
              <ul className="events">
                {timed.map((m) => (
                  <EventRow key={`${m.id}@${m.start}`} m={m} now={now} />
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}

function EventRow({ m, now }: { m: Meeting; now: number }) {
  const start = Date.parse(m.start);
  const end = Date.parse(m.end);
  const past = end <= now;
  const live = start <= now && now < end;
  const status = m.responseStatus ?? 'accepted';
  const kind = m.eventType === 'focusTime' ? 'focus' : m.eventType === 'outOfOffice' ? 'ooo' : 'meeting';
  return (
    <li className={`event kind-${kind} rsvp-${status}${past ? ' past' : ''}${live ? ' live' : ''}`}>
      <span className="event-time">
        {timeOf(m.start)}–{timeOf(m.end)}
      </span>
      <span className="event-main">
        <span className="event-title">{m.title}</span>
        <span className="event-meta">
          {live && <span className="pill on-now">On now</span>}
          {status !== 'accepted' && <span className="pill">{RESPONSE_LABELS[status]}</span>}
          {kind === 'focus' && <span className="pill">focus time</span>}
          {kind === 'ooo' && <span className="pill">out of office</span>}
          {m.location && <span className="muted">{m.location}</span>}
          {m.attendeeCount !== undefined && m.attendeeCount > 1 && <span className="muted">{m.attendeeCount} people</span>}
        </span>
      </span>
      <span className="event-actions">
        {m.joinUrl && !past && (
          <a className="btn small primary" href={m.joinUrl} target="_blank" rel="noreferrer noopener">
            Join
          </a>
        )}
        {m.htmlLink && (
          <a className="btn small" href={m.htmlLink} target="_blank" rel="noreferrer noopener" title="Open in Google Calendar">
            ↗
          </a>
        )}
      </span>
    </li>
  );
}
