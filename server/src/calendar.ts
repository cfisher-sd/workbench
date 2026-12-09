import type { CalendarState } from '../../shared/calendar.ts';
import type { GreenItem } from '../../shared/lights.ts';
import { agendaWindow, isWatchable, MEETING_SOON_MINUTES, occurrenceKey, type Meeting } from '../../shared/meetings.ts';
import type { Settings } from '../../shared/settings.ts';
import { Backoff, loadGoogleEvents, NotConfiguredError, RetryLaterError, type GoogleAuth } from './google.ts';
import { sampleMeetings } from './sampleCalendar.ts';

export type EventsLoader = (from: Date, to: Date) => Promise<{ items: Meeting[]; calendarName: string }>;

/** The calendar's state: Google's events once signed in, sample data until then. Polls and pushes. */
export class CalendarService {
  private state: CalendarState;
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;
  private readonly deps: {
    load: EventsLoader;
    settings: () => Settings;
    onChange: (s: CalendarState) => void;
    now?: () => Date;
  };

  constructor(deps: CalendarService['deps']) {
    this.deps = deps;
    this.state = { items: sampleMeetings(this.now()), kind: 'sample', calendarName: null, fetchedAt: null, refreshing: false, error: null, retryAt: null };
  }

  static google(auth: GoogleAuth, settings: () => Settings, onChange: (s: CalendarState) => void, fetchImpl?: typeof fetch): CalendarService {
    const backoff = new Backoff();
    return new CalendarService({
      load: (from, to) => loadGoogleEvents(auth, from, to, { pollMs: settings().calendar.pollSeconds * 1000, backoff, fetchImpl }),
      settings,
      onChange,
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  get(): CalendarState {
    return this.state;
  }

  /** Live meetings only; sample data never warns. */
  live(): Meeting[] {
    return this.state.kind === 'live' ? this.state.items : [];
  }

  /** Fetches now. Concurrent calls share one fetch. */
  refresh(): Promise<void> {
    this.inflight ??= this.doRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doRefresh(): Promise<void> {
    this.set({ refreshing: true });
    const { from, to } = agendaWindow(this.now());
    try {
      const { items, calendarName } = await this.deps.load(from, to);
      this.set({ items, kind: 'live', calendarName: calendarName || null, fetchedAt: this.now().toISOString(), error: null, retryAt: null, refreshing: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof NotConfiguredError) {
        // Not set up (or signed out): back to sample data.
        this.set({ items: sampleMeetings(this.now()), kind: 'sample', calendarName: null, fetchedAt: null, error: null, retryAt: null, refreshing: false });
      } else {
        this.set({ error: message, retryAt: err instanceof RetryLaterError ? new Date(err.until).toISOString() : null, refreshing: false });
      }
    }
  }

  start(): void {
    const loop = () => {
      void this.refresh().finally(() => {
        this.timer = setTimeout(loop, this.deps.settings().calendar.pollSeconds * 1000);
      });
    };
    loop();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(patch: Partial<CalendarState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onChange(this.state);
  }
}

/** The calendar light: green for each meeting starting within 15 minutes. */
export function calendarGreen(live: readonly Meeting[], now: number): GreenItem[] {
  const out: GreenItem[] = [];
  for (const m of live) {
    const start = Date.parse(m.start);
    if (isWatchable(m) && start > now && start - now <= MEETING_SOON_MINUTES * 60_000) {
      out.push({ key: occurrenceKey(m), text: `${m.title} in ${Math.ceil((start - now) / 60_000)} min` });
    }
  }
  return out;
}
