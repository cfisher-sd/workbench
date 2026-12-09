import path from 'node:path';
import {
  bannerState,
  dueWarnings,
  isQuiet,
  keyStart,
  occurrenceKey,
  warningKey,
  type AlertState,
  type Meeting,
  type MeetingWarning,
  type WarningLevel,
} from '../../shared/meetings.ts';
import type { MeetingSettings } from '../../shared/settings.ts';
import type { Notifier } from './notify.ts';
import type { SoundPlayer } from './sound.ts';
import { readJson, writeJson } from './store.ts';

/** Keys are kept a little past their meeting's start, then forgotten. */
const KEEP_AFTER_START_MS = 60 * 60_000;
const MAX_SNOOZE_MS = 60 * 60_000;

export function warningNotice(w: MeetingWarning, now: number): { title: string; subtitle: string; body: string } {
  const minutes = Math.max(0, Math.round((Date.parse(w.meeting.start) - now) / 60_000));
  return {
    title: w.level === 'final' ? 'Meeting starting' : 'Meeting soon',
    subtitle: `${w.meeting.title} ${minutes <= 0 ? 'starting now' : `in ${minutes} min`}`,
    body: w.meeting.joinUrl ? 'Join link ready in Workbench.' : w.meeting.location || 'No join link.',
  };
}

/**
 * Every tick, works out which warnings are due and announces them: pushed to every page, a silent
 * notification, and one alert sound per tick (the final cue if any warning is final). Quiet meetings
 * (see isQuiet) only reach the pages. What fired, was dismissed or snoozed is kept in
 * meeting-alerts.json, so a restart doesn't warn twice.
 */
export class MeetingWatcher {
  private readonly fired = new Set<string>();
  private readonly dismissed = new Set<string>();
  private readonly snoozed = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private readonly wakeups = new Set<NodeJS.Timeout>();
  private running = false;
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string;
  private readonly deps: {
    dataDir: string;
    meetings: () => Meeting[];
    settings: () => MeetingSettings;
    publishWarning: (w: MeetingWarning) => void;
    publishAlerts: (a: AlertState) => void;
    notify: Notifier;
    play: SoundPlayer;
    now?: () => number;
  };

  constructor(deps: MeetingWatcher['deps']) {
    this.deps = deps;
    this.file = path.join(deps.dataDir, 'meeting-alerts.json');
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  alerts(): AlertState {
    return { dismissed: [...this.dismissed], snoozed: Object.fromEntries(this.snoozed) };
  }

  async load(): Promise<void> {
    const saved = ((await readJson(this.file)) ?? {}) as { fired?: unknown; dismissed?: unknown; snoozed?: unknown };
    const now = this.now();
    const fresh = (k: unknown): k is string => typeof k === 'string' && now < keyStart(k) + KEEP_AFTER_START_MS;
    for (const [list, set] of [
      [saved.fired, this.fired],
      [saved.dismissed, this.dismissed],
    ] as const) {
      if (Array.isArray(list)) for (const k of list) if (fresh(k)) set.add(k);
    }
    if (saved.snoozed && typeof saved.snoozed === 'object') {
      for (const [occ, until] of Object.entries(saved.snoozed as Record<string, unknown>)) {
        if (typeof until === 'number' && fresh(occ)) this.snoozed.set(occ, until);
      }
    }
  }

  async tick(): Promise<MeetingWarning[]> {
    const now = this.now();
    const items = this.deps.meetings();
    const s = this.deps.settings();
    const { due, suppressed } = dueWarnings(items, now, s, this.fired);
    let changed = this.prune(now);
    let alertsChanged = false;
    for (const key of suppressed) {
      this.fired.add(key);
      changed = true;
    }
    const ended = new Set<string>();
    for (const [occ, until] of this.snoozed) {
      if (until <= now) {
        this.snoozed.delete(occ);
        ended.add(occ);
        changed = alertsChanged = true;
      }
    }
    const fresh: MeetingWarning[] = [];
    for (const w of due) {
      this.fired.add(w.key);
      changed = true;
      const occ = occurrenceKey(w.meeting);
      // Dismissed before the server reached it: stay quiet. Snoozed: it sounds when the snooze ends.
      if (this.dismissed.has(w.key) || this.snoozed.has(occ) || ended.has(occ)) continue;
      fresh.push(w);
    }
    for (const occ of ended) {
      const m = items.find((x) => occurrenceKey(x) === occ);
      const shown = m ? bannerState([m], now, s, { dismissed: [...this.dismissed], snoozed: {} }) : null;
      if (shown) {
        const level: WarningLevel = shown.level === 'first' ? 'first' : 'final';
        fresh.push({ key: warningKey(shown.meeting, level), level, meeting: shown.meeting });
      }
    }
    const loud = fresh.filter((w) => !isQuiet(w.meeting, items, s.workHoursOnly));
    if (loud.length > 0 && s.sound) {
      void this.deps.play(loud.some((w) => w.level === 'final') ? s.finalSound : s.firstSound, s.volume).catch(() => {});
    }
    for (const w of fresh) {
      this.deps.publishWarning(w);
      if (s.notifications && loud.includes(w)) {
        await this.deps.notify(warningNotice(w, now)).catch(() => {});
      }
    }
    if (alertsChanged) this.deps.publishAlerts(this.alerts());
    if (changed) await this.save();
    return fresh;
  }

  /** Hides the occurrence's banner until `until`; its warning sounds again then. */
  async snooze(occurrence: string, until: number): Promise<void> {
    const now = this.now();
    if (!Number.isFinite(keyStart(occurrence))) throw new Error('Which meeting? The occurrence needs its start time.');
    if (!Number.isFinite(until) || until <= now || until > now + MAX_SNOOZE_MS) throw new Error('A snooze has to end within the next hour.');
    this.snoozed.set(occurrence, until);
    this.wake(until - now);
    this.deps.publishAlerts(this.alerts());
    await this.save();
  }

  /** Records a banner dismissal (`<occurrence>#<level>`), so that level never sounds or shows again. */
  async dismiss(key: string): Promise<void> {
    if (!Number.isFinite(keyStart(key)) || !/#(first|final|live)$/.test(key)) throw new Error('Not a warning key.');
    this.dismissed.add(key);
    this.deps.publishAlerts(this.alerts());
    await this.save();
  }

  /** Join acknowledges the meeting: its banner and every later warning go, on-now included. */
  async join(occurrence: string): Promise<void> {
    if (!Number.isFinite(keyStart(occurrence)) || occurrence.includes('#')) throw new Error('Which meeting? The occurrence needs its start time.');
    for (const level of ['first', 'final', 'live'] as const) this.dismissed.add(`${occurrence}#${level}`);
    this.snoozed.delete(occurrence);
    this.deps.publishAlerts(this.alerts());
    await this.save();
  }

  /** A sample warning through the banner, a notification and the sound. */
  async test(): Promise<void> {
    const now = this.now();
    const meeting: Meeting = {
      id: `test-${now}`,
      title: 'Test meeting',
      start: new Date(now + 2 * 60_000).toISOString(),
      end: new Date(now + 32 * 60_000).toISOString(),
      allDay: false,
      responseStatus: 'accepted',
      joinUrl: 'https://meet.google.com/',
    };
    const w: MeetingWarning = { key: warningKey(meeting, 'final'), level: 'final', meeting };
    const s = this.deps.settings();
    this.deps.publishWarning(w);
    if (s.sound) void this.deps.play(s.finalSound, s.volume).catch(() => {});
    if (s.notifications) await this.deps.notify(warningNotice(w, now));
  }

  start(intervalMs = 15_000): void {
    this.running = true;
    for (const until of this.snoozed.values()) this.wake(until - this.now());
    const loop = () => {
      void this.tick().finally(() => {
        if (this.running) this.timer = setTimeout(loop, intervalMs);
      });
    };
    loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    for (const t of this.wakeups) clearTimeout(t);
    this.wakeups.clear();
  }

  private wake(ms: number): void {
    if (!this.running) return;
    const t = setTimeout(
      () => {
        this.wakeups.delete(t);
        void this.tick();
      },
      Math.max(0, ms) + 250,
    );
    this.wakeups.add(t);
  }

  private prune(now: number): boolean {
    let changed = false;
    for (const set of [this.fired, this.dismissed]) {
      for (const key of set) {
        if (!(now < keyStart(key) + KEEP_AFTER_START_MS)) {
          set.delete(key);
          changed = true;
        }
      }
    }
    for (const occ of this.snoozed.keys()) {
      if (!(now < keyStart(occ) + KEEP_AFTER_START_MS)) {
        this.snoozed.delete(occ);
        changed = true;
      }
    }
    return changed;
  }

  private save(): Promise<void> {
    const state = { fired: [...this.fired], dismissed: [...this.dismissed], snoozed: Object.fromEntries(this.snoozed) };
    this.saving = this.saving.then(
      () => writeJson(this.file, state),
      () => writeJson(this.file, state),
    );
    return this.saving.catch(() => undefined);
  }
}
