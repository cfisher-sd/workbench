import { formatCountdown, occurrenceKey, type BannerState } from '../../../shared/meetings.ts';
import { api } from '../api.ts';
import { timeOf } from '../time.ts';

const HEADINGS = { first: 'Meeting soon', final: 'Starting now', live: 'On now' } as const;

/** Floats over the top of every page, so nothing under it moves when it comes and goes. */
export function Banner({ state, hide }: { state: BannerState; hide: (key: string) => void }) {
  const { meeting, level, msUntil } = state;
  const occurrence = occurrenceKey(meeting);
  const fail = () => {};
  return (
    <div className={`banner banner-${level}`} role="alert">
      <div className="banner-text">
        <span className="banner-level">{HEADINGS[level]}</span>
        <strong className="banner-title">{meeting.title}</strong>
        <span className="banner-when">
          {timeOf(meeting.start)} · {level === 'live' ? `started ${formatCountdown(msUntil).replace('+', '')} ago` : `in ${formatCountdown(msUntil)}`}
        </span>
      </div>
      <div className="banner-actions">
        {meeting.joinUrl && (
          <a
            className="btn primary"
            href={meeting.joinUrl}
            target="_blank"
            rel="noreferrer noopener"
            onClick={() => {
              hide(state.dismissKey);
              api.join(occurrence).catch(fail);
            }}
          >
            Join
          </a>
        )}
        <button type="button" className="btn" onClick={() => api.snooze(occurrence, 1).catch(fail)}>
          Snooze 1 min
        </button>
        <button
          type="button"
          className="btn"
          aria-label="Dismiss"
          onClick={() => {
            hide(state.dismissKey);
            api.dismissWarning(state.dismissKey).catch(fail);
          }}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
