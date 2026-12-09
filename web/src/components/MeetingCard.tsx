import { nextUp, onAir, type Meeting } from '../../../shared/meetings.ts';
import { go } from '../route.ts';
import { timeOf } from '../time.ts';

/** The sidebar's "On now" and "Next up", from live calendar data only. */
export function MeetingCard({ live, now }: { live: readonly Meeting[]; now: number }) {
  const on = onAir(live, now)[0] ?? null;
  const next = nextUp(live, now);
  if (!on && !next) return null;
  return (
    <button type="button" className="meeting-card" onClick={() => go({ kind: 'tab', tab: 'calendar' })} title="Open Calendar">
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
