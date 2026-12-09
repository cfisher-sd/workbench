import type { Meeting } from './meetings.ts';

/** What the Calendar tab, banner and sidebar draw. */
export interface CalendarState {
  items: Meeting[];
  /** 'sample' until Google is set up; sample data never warns or lights. */
  kind: 'live' | 'sample';
  /** The calendar's name from Google, e.g. your email. */
  calendarName: string | null;
  fetchedAt: string | null;
  refreshing: boolean;
  /** The last refresh's error; the previous items stay. */
  error: string | null;
  /** Google asked us to wait until this time. */
  retryAt: string | null;
}

export interface GoogleStatus {
  clientImported: boolean;
  /** The start of the client id, to recognize it. */
  clientIdPrefix?: string;
  signedIn: boolean;
  /** Google rejected the stored sign-in; only signing in again fixes it. */
  needsSignIn: boolean;
  redirectUri: string;
}

/** macOS's own alert sounds, in /System/Library/Sounds. */
export const SYSTEM_SOUNDS = ['Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero', 'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink'] as const;
export type SystemSound = (typeof SYSTEM_SOUNDS)[number];

export function isSystemSound(v: unknown): v is SystemSound {
  return typeof v === 'string' && (SYSTEM_SOUNDS as readonly string[]).includes(v);
}
