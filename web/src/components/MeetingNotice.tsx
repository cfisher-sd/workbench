import { formatCountdown, nextUp, occurrenceKey, onAir, type BannerState, type Meeting } from '../../../shared/meetings.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { timeOf } from '../time.ts';

const HEADINGS = { first: 'Meeting soon', final: 'Starting now', live: 'On now' } as const;

/**
 * The sidebar's meeting notice, under the logo. Quiet, it says what's on now and next. When a warning
 * is due it lights up (brass, then red at the final warning, green once it's on) with a countdown, Join,
 * Snooze and ✕, and stays until you act on it.
 */
export function MeetingNotice({ warning, live, now, hide }: { warning: BannerState | null; live: readonly Meeting[]; now: number; hide: (key: string) => void }) {
  if (warning) {
    const { meeting, level, msUntil } = warning;
    const occurrence = occurrenceKey(meeting);
    const fail = () => {};
    return (
      <div className={`notice notice-${level}`} role="status" aria-live="polite">
        <span className="notice-level">{HEADINGS[level]}</span>
        <button type="button" className="notice-title" title={meeting.title} onClick={() => go({ kind: 'tab', tab: 'calendar' })}>
          {meeting.title}
        </button>
        <span className="notice-when">
          {timeOf(meeting.start)} · {level === 'live' ? `started ${formatCountdown(msUntil).replace('+', '')} ago` : `in ${formatCountdown(msUntil)}`}
        </span>
        <span className="notice-actions">
          {meeting.joinUrl && (
            <a
              className="btn primary small"
              href={meeting.joinUrl}
              target="_blank"
              rel="noreferrer noopener"
              onClick={() => {
                hide(warning.dismissKey);
                api.join(occurrence).catch(fail);
              }}
            >
              Join
            </a>
          )}
          <button type="button" className="btn small" title="Snooze 1 minute" onClick={() => api.snooze(occurrence, 1).catch(fail)}>
            Snooze
          </button>
          <button
            type="button"
            className="btn small"
            aria-label="Dismiss"
            title="Dismiss this warning"
            onClick={() => {
              hide(warning.dismissKey);
              api.dismissWarning(warning.dismissKey).catch(fail);
            }}
          >
            ✕
          </button>
        </span>
      </div>
    );
  }
  const on = onAir(live, now)[0] ?? null;
  const next = nextUp(live, now);
  if (!on && !next) return null;
  return (
    <button type="button" className="notice notice-quiet" onClick={() => go({ kind: 'tab', tab: 'calendar' })} title="Open Calendar">
      {on && (
        <span className="mc-row">
          <span className="mc-label on">On now</span>
          <span className="mc-title">{on.title}</span>
        </span>
      )}
      {next && (
        <span className="mc-row">
          <span className="mc-label">Next up · {timeOf(next.start)}</span>
          <span className="mc-title">{next.title}</span>
        </span>
      )}
    </button>
  );
}
