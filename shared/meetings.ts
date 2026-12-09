// Meetings and their warnings. Pure logic shared by the server (which fires notifications and sounds)
// and the UI (which draws the banner and its countdown). Nothing here reads the clock; callers pass `now`.

export type ResponseStatus = 'accepted' | 'tentative' | 'declined' | 'needsAction';
export type MeetingEventType = 'focusTime' | 'outOfOffice';
export type WarningLevel = 'first' | 'final';
export type BannerLevel = WarningLevel | 'live';

export interface Meeting {
  id: string;
  title: string;
  /** ISO timestamps. An all-day event starts at local midnight. */
  start: string;
  end: string;
  allDay: boolean;
  /** My answer. My own events, guests or not, count as accepted. */
  responseStatus?: ResponseStatus;
  eventType?: MeetingEventType;
  joinUrl?: string;
  location?: string;
  description?: string;
  /** The event in Google Calendar. */
  htmlLink?: string;
  attendeeCount?: number;
}

export interface MeetingWarning {
  key: string;
  level: WarningLevel;
  meeting: Meeting;
}

export interface WarningConfig {
  firstWarningMinutes: number;
  finalWarningMinutes: number;
}

const MIN = 60_000;

/** How long after a meeting starts the banner keeps showing it as on now. */
export const LIVE_GRACE_MS = 5 * MIN;

/** The calendar light turns green this long before a meeting starts. */
export const MEETING_SOON_MINUTES = 15;

/** What every calendar source fetches: local midnight yesterday through local midnight 8 days ahead. */
export function agendaWindow(now: Date): { from: Date; to: Date } {
  const from = new Date(now);
  from.setDate(from.getDate() - 1);
  from.setHours(0, 0, 0, 0);
  const to = new Date(now);
  to.setDate(to.getDate() + 8);
  to.setHours(0, 0, 0, 0);
  return { from, to };
}

/**
 * Only meetings I accepted warn (my own events count as accepted). No reply, maybe, declined and
 * all-day events never warn. The banner, sidebar, lights and server all use this one rule.
 */
export function isWatchable(m: Meeting): boolean {
  return !m.allDay && m.responseStatus === 'accepted' && Number.isFinite(Date.parse(m.start)) && Number.isFinite(Date.parse(m.end));
}

/** Monday to Friday, 8 am up to 7 pm, on the Mac's clock. */
export function inWorkHours(ms: number): boolean {
  const d = new Date(ms);
  const day = d.getDay();
  const hour = d.getHours();
  return day >= 1 && day <= 5 && hour >= 8 && hour < 19;
}

function isOutOfOffice(m: Meeting): boolean {
  return m.eventType === 'outOfOffice' && m.responseStatus !== 'declined';
}

/**
 * A quiet event's warnings make no sound and send no notification; the banner still shows them. Quiet
 * means out-of-office time itself, starting during out-of-office time, or (when `workHoursOnly`)
 * starting outside work hours. The start decides, so an 8 am meeting's 7:50 warning still sounds.
 */
export function isQuiet(m: Meeting, all: readonly Meeting[], workHoursOnly: boolean): boolean {
  if (isOutOfOffice(m)) {
    return true;
  }
  const start = Date.parse(m.start);
  if (workHoursOnly && !inWorkHours(start)) {
    return true;
  }
  return all.some((o) => isOutOfOffice(o) && Date.parse(o.start) <= start && start < Date.parse(o.end));
}

/** One occurrence of a meeting. The start is part of it, so a rescheduled meeting warns again. */
export function occurrenceKey(m: Meeting): string {
  return `${m.id}@${m.start}`;
}

export function warningKey(m: Meeting, level: BannerLevel): string {
  return `${occurrenceKey(m)}#${level}`;
}

/** The start time inside an occurrence or warning key (ids may contain "@"; ISO starts never do). */
export function keyStart(key: string): number {
  const at = key.lastIndexOf('@');
  if (at < 0) return Number.NaN;
  const hash = key.indexOf('#', at);
  return Date.parse(hash < 0 ? key.slice(at + 1) : key.slice(at + 1, hash));
}

function leads(cfg: WarningConfig): { first: number; final: number } {
  const a = Math.max(1, cfg.firstWarningMinutes);
  const b = Math.max(1, cfg.finalWarningMinutes);
  return { first: Math.max(a, b) * MIN, final: Math.min(a, b) * MIN };
}

/**
 * The warnings due at `now` that haven't fired. A meeting first seen inside the final window gets only
 * the final warning; its first comes back in `suppressed` so it is recorded and never sent stale.
 */
export function dueWarnings(
  meetings: readonly Meeting[],
  now: number,
  cfg: WarningConfig,
  fired: ReadonlySet<string>,
): { due: MeetingWarning[]; suppressed: string[] } {
  const { first, final } = leads(cfg);
  const due: MeetingWarning[] = [];
  const suppressed: string[] = [];
  for (const m of meetings) {
    if (!isWatchable(m)) continue;
    const start = Date.parse(m.start);
    if (now >= start) continue;
    const firstKey = warningKey(m, 'first');
    const finalKey = warningKey(m, 'final');
    if (now >= start - final) {
      if (!fired.has(finalKey)) due.push({ key: finalKey, level: 'final', meeting: m });
      if (!fired.has(firstKey)) suppressed.push(firstKey);
    } else if (now >= start - first && !fired.has(firstKey)) {
      due.push({ key: firstKey, level: 'first', meeting: m });
    }
  }
  due.sort((x, y) => Date.parse(x.meeting.start) - Date.parse(y.meeting.start));
  return { due, suppressed };
}

export interface BannerState {
  meeting: Meeting;
  level: BannerLevel;
  /** Until start; negative once on. */
  msUntil: number;
  dismissKey: string;
}

export interface AlertState {
  /** Warning keys dismissed in the banner (or acknowledged by Join). */
  dismissed: string[];
  /** Occurrence key → epoch ms the snooze ends. */
  snoozed: Record<string, number>;
}

/** The meeting the banner shows at `now`, or null. Earliest start wins. */
export function bannerState(meetings: readonly Meeting[], now: number, cfg: WarningConfig, alerts: AlertState): BannerState | null {
  const { first, final } = leads(cfg);
  const dismissed = new Set(alerts.dismissed);
  let best: BannerState | null = null;
  for (const m of meetings) {
    if (!isWatchable(m)) continue;
    const start = Date.parse(m.start);
    const end = Date.parse(m.end);
    if (now < start - first || now >= end || now >= start + LIVE_GRACE_MS) continue;
    const level: BannerLevel = now >= start ? 'live' : now >= start - final ? 'final' : 'first';
    const dismissKey = warningKey(m, level);
    if (dismissed.has(dismissKey)) continue;
    const snooze = alerts.snoozed[occurrenceKey(m)];
    if (snooze !== undefined && now < snooze) continue;
    if (best === null || start < Date.parse(best.meeting.start)) {
      best = { meeting: m, level, msUntil: start - now, dismissKey };
    }
  }
  return best;
}

/** Watchable meetings on now (started, not ended), earliest first. */
export function onAir(meetings: readonly Meeting[], now: number): Meeting[] {
  return meetings.filter((m) => isWatchable(m) && Date.parse(m.start) <= now && now < Date.parse(m.end)).sort((a, b) => a.start.localeCompare(b.start));
}

/** The first watchable meeting to start after `now`. */
export function nextUp(meetings: readonly Meeting[], now: number): Meeting | null {
  let best: Meeting | null = null;
  for (const m of meetings) {
    if (isWatchable(m) && Date.parse(m.start) > now && (best === null || Date.parse(m.start) < Date.parse(best.start))) {
      best = m;
    }
  }
  return best;
}

const JOIN_PATTERNS: RegExp[] = [
  /https:\/\/meet\.google\.com\/[a-z0-9-]+(?:\?[^\s"'<>)]*)?/i,
  /https:\/\/(?:[\w-]+\.)?zoom\.us\/(?:j|my|w)\/[^\s"'<>)]+/i,
  /https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^\s"'<>)]+/i,
  /https:\/\/(?:[\w-]+\.)?webex\.com\/[^\s"'<>)]+/i,
];

/** The first video-call link in any of the given strings. */
export function findJoinUrl(...texts: (string | undefined)[]): string | undefined {
  for (const pattern of JOIN_PATTERNS) {
    for (const text of texts) {
      const match = text?.match(pattern);
      if (match) return match[0];
    }
  }
  return undefined;
}

/** "9:05" under an hour, "1h 05m" above; negative counts up ("+2:10"). */
export function formatCountdown(ms: number): string {
  const sign = ms < 0 ? '+' : '';
  const total = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${sign}${h}h ${String(m).padStart(2, '0')}m` : `${sign}${m}:${String(s).padStart(2, '0')}`;
}

/** Words for each answer, so it's never told by colour alone. */
export const RESPONSE_LABELS: Record<ResponseStatus, string> = {
  accepted: 'accepted',
  tentative: 'maybe',
  needsAction: 'no reply',
  declined: 'declined',
};
