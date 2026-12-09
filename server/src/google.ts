// Google Calendar through the Calendar API, signed in with your own OAuth client (a "Desktop app" client
// from a Google Cloud project). Adapted from Bebop's provider.
//
// Sign-in is Google's installed-app loopback flow with PKCE: Settings opens Google's consent page, Google
// sends the browser back to Workbench on 127.0.0.1, and Workbench trades the one-time code for a refresh
// token. The client and the refresh token live in the Keychain; access tokens only in memory.

import { createHash, randomBytes } from 'node:crypto';
import type { GoogleStatus } from '../../shared/calendar.ts';
import { findJoinUrl, type Meeting, type MeetingEventType, type ResponseStatus } from '../../shared/meetings.ts';
import type { SecretStore } from './secrets.ts';

/** Keychain account holding `{"clientId","clientSecret"}`. */
export const GOOGLE_CLIENT_SECRET = 'google-oauth-client';
/** Keychain account holding the refresh token. */
export const GOOGLE_REFRESH_TOKEN = 'google-refresh-token';

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

/** Google sends the browser back here. 127.0.0.1 passes the Host check. */
export function googleRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}/oauth/google/callback`;
}

/** Not set up yet: the calendar shows sample data. */
export class NotConfiguredError extends Error {}
/** Google revoked or expired the sign-in: only signing in again fixes it. */
export class SignInAgainError extends Error {}
/** Google is rate-limiting; try again after `until`. */
export class RetryLaterError extends Error {
  readonly until: number;
  constructor(message: string, until: number) {
    super(message);
    this.until = until;
  }
}

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

/** Reads the client file Google Cloud lets you download. Only a "Desktop app" client works. Errors never quote it. */
export function parseClientFile(text: string): GoogleClient {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON. Download the OAuth client file again from Google Cloud → Clients.');
  }
  const o = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  if (o.web && !o.installed) {
    throw new Error('That is a "Web application" client. Create a "Desktop app" OAuth client and import its file.');
  }
  const installed = typeof o.installed === 'object' && o.installed !== null ? (o.installed as Record<string, unknown>) : null;
  if (!installed) {
    throw new Error('That file is not an OAuth client file. Download it from Google Cloud → Clients → your Desktop app client.');
  }
  const clientId = typeof installed.client_id === 'string' ? installed.client_id.trim() : '';
  const clientSecret = typeof installed.client_secret === 'string' ? installed.client_secret.trim() : '';
  if (!/\.apps\.googleusercontent\.com$/.test(clientId) || !clientSecret) {
    throw new Error('The client file is missing its client id or secret. Download it again from Google Cloud → Clients.');
  }
  return { clientId, clientSecret };
}

const SIGN_IN_AGAIN = 'Google sign-in expired or was revoked. Click "Sign in again" in Settings → Integrations.';
const PENDING_MS = 10 * 60_000;
const EXPIRY_MARGIN_MS = 60_000;

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

export class GoogleAuth {
  private readonly secrets: SecretStore;
  private readonly fetchImpl: typeof fetch;
  private readonly redirectUri: string;
  private readonly now: () => number;
  private readonly pending = new Map<string, { verifier: string; createdAt: number }>();
  private access: { token: string; expiresAt: number } | null = null;
  private needsSignIn = false;

  constructor(deps: { secrets: SecretStore; redirectUri: string; fetchImpl?: typeof fetch; now?: () => number }) {
    this.secrets = deps.secrets;
    this.redirectUri = deps.redirectUri;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  async client(): Promise<GoogleClient | null> {
    const raw = await this.secrets.get(GOOGLE_CLIENT_SECRET);
    if (!raw) return null;
    try {
      const p = JSON.parse(raw) as Partial<GoogleClient>;
      return typeof p.clientId === 'string' && typeof p.clientSecret === 'string' ? { clientId: p.clientId, clientSecret: p.clientSecret } : null;
    } catch {
      return null;
    }
  }

  async status(): Promise<GoogleStatus> {
    const client = await this.client();
    const signedIn = (await this.secrets.get(GOOGLE_REFRESH_TOKEN)) !== null;
    return {
      clientImported: client !== null,
      clientIdPrefix: client ? `${client.clientId.slice(0, 16)}…` : undefined,
      signedIn,
      needsSignIn: signedIn && this.needsSignIn,
      redirectUri: this.redirectUri,
    };
  }

  /** Stores the client from its file. A different client invalidates the old sign-in. */
  async importClient(fileText: string): Promise<GoogleStatus> {
    const next = parseClientFile(fileText);
    const previous = await this.client();
    await this.secrets.set(GOOGLE_CLIENT_SECRET, JSON.stringify(next));
    if (previous && previous.clientId !== next.clientId) {
      await this.forgetTokens();
    }
    return this.status();
  }

  async removeClient(): Promise<GoogleStatus> {
    await this.signOut();
    await this.secrets.delete(GOOGLE_CLIENT_SECRET);
    return this.status();
  }

  /** Google's consent URL, with a fresh `state` and PKCE challenge. */
  async startSignIn(): Promise<string> {
    const client = await this.client();
    if (!client) throw new NotConfiguredError('Import your Google OAuth client file first.');
    this.prunePending();
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.pending.set(state, { verifier, createdAt: this.now() });
    const params = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPE,
      access_type: 'offline',
      // Always show consent, so Google returns a refresh token even after an earlier sign-in.
      prompt: 'consent',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state,
    });
    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
  }

  /** Finishes a sign-in from Google's redirect. `state` must match one this server started. */
  async finishSignIn(q: { code?: string; state?: string; error?: string }): Promise<void> {
    const pending = q.state ? this.pending.get(q.state) : undefined;
    if (!q.state || !pending || this.now() - pending.createdAt > PENDING_MS) {
      throw new Error('This sign-in link is unknown or has expired. Start again from Settings → Integrations.');
    }
    this.pending.delete(q.state);
    if (q.error) {
      const hint = q.error === 'access_denied' || q.error === 'admin_policy_enforced' ? ' If you allowed access, your Workspace admin may block apps they have not approved.' : '';
      throw new Error(`Google did not sign you in (${q.error}).${hint}`);
    }
    if (!q.code) throw new Error('Google sent no sign-in code. Start again from Settings → Integrations.');
    const client = await this.client();
    if (!client) throw new NotConfiguredError('Import your Google OAuth client file first.');
    const body = await this.token({
      grant_type: 'authorization_code',
      code: q.code,
      code_verifier: pending.verifier,
      redirect_uri: this.redirectUri,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    });
    if (!body.refresh_token) {
      throw new Error('Google returned no refresh token. Remove Workbench at myaccount.google.com → Security → Third-party access, then sign in again.');
    }
    await this.secrets.set(GOOGLE_REFRESH_TOKEN, body.refresh_token);
    this.needsSignIn = false;
    this.remember(body);
  }

  async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - EXPIRY_MARGIN_MS > this.now()) return this.access.token;
    const client = await this.client();
    if (!client) throw new NotConfiguredError('Import your Google OAuth client file in Settings → Integrations, then sign in with Google.');
    const refreshToken = await this.secrets.get(GOOGLE_REFRESH_TOKEN);
    if (!refreshToken) throw new NotConfiguredError('Sign in with Google in Settings → Integrations.');
    const body = await this.token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.clientId, client_secret: client.clientSecret });
    this.remember(body);
    return this.access!.token;
  }

  invalidate(): void {
    this.access = null;
  }

  /** Revokes the refresh token at Google (best effort) and deletes it. */
  async signOut(): Promise<GoogleStatus> {
    const refreshToken = await this.secrets.get(GOOGLE_REFRESH_TOKEN);
    if (refreshToken) {
      try {
        await this.fetchImpl(GOOGLE_REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: refreshToken }).toString(),
          signal: AbortSignal.timeout(5_000),
        });
      } catch {
        // Offline: the token is still deleted here, and Google expires unused tokens.
      }
    }
    await this.forgetTokens();
    return this.status();
  }

  private async forgetTokens(): Promise<void> {
    await this.secrets.delete(GOOGLE_REFRESH_TOKEN);
    this.access = null;
    this.needsSignIn = false;
  }

  private remember(body: TokenResponse): void {
    if (!body.access_token) throw new Error('Google returned no access token.');
    this.access = { token: body.access_token, expiresAt: this.now() + (body.expires_in ?? 3600) * 1000 };
  }

  private async token(form: Record<string, string>): Promise<TokenResponse> {
    const res = await this.fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as TokenResponse;
    if (res.ok) return body;
    if (body.error === 'invalid_grant' && form.grant_type === 'refresh_token') {
      this.needsSignIn = true;
      this.access = null;
      throw new SignInAgainError(SIGN_IN_AGAIN);
    }
    if (body.error === 'invalid_client' || body.error === 'unauthorized_client') {
      throw new Error(`Google rejected the OAuth client (${body.error}). Import the Desktop app client file again.`);
    }
    throw new Error(`Google sign-in failed: ${res.status}${body.error ? ` ${body.error}` : ''}${body.error_description ? ` (${body.error_description})` : ''}`);
  }

  private prunePending(): void {
    const now = this.now();
    for (const [state, p] of this.pending) {
      if (now - p.createdAt > PENDING_MS) this.pending.delete(state);
    }
    while (this.pending.size >= 5) {
      const oldest = this.pending.keys().next().value;
      if (oldest === undefined) break;
      this.pending.delete(oldest);
    }
  }
}

// ---------- events ----------

interface ApiDate {
  date?: string;
  dateTime?: string;
}

interface ApiPerson {
  self?: boolean;
  responseStatus?: string;
}

export interface ApiEvent {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  eventType?: string;
  start?: ApiDate;
  end?: ApiDate;
  attendees?: ApiPerson[];
  organizer?: ApiPerson;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
}

const RESPONSES: Record<string, ResponseStatus> = { accepted: 'accepted', declined: 'declined', tentative: 'tentative', needsAction: 'needsAction' };
const EVENT_TYPES: Record<string, MeetingEventType> = { focusTime: 'focusTime', outOfOffice: 'outOfOffice' };

/** An API date as ISO. A date-only (all-day) value is that local date at 00:00. */
export function toIso(d: ApiDate | undefined): string | null {
  if (d?.dateTime) {
    const t = Date.parse(d.dateTime);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  if (d?.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) {
    const [y, m, day] = d.date.split('-').map(Number);
    return new Date(y!, m! - 1, day!).toISOString();
  }
  return null;
}

/** My answer from my attendee entry. An event I organized, guests or not, counts as accepted. */
export function myResponse(e: ApiEvent): ResponseStatus | undefined {
  const me = e.attendees?.find((a) => a.self);
  if (me) return RESPONSES[me.responseStatus ?? ''] ?? 'needsAction';
  return e.organizer?.self || !e.attendees?.length ? 'accepted' : undefined;
}

/** Calendar API events as meetings: cancelled and working-location entries dropped; declined kept. */
export function mapApiEvents(items: readonly ApiEvent[]): Meeting[] {
  const out: Meeting[] = [];
  for (const e of items) {
    if (e.status === 'cancelled' || e.eventType === 'workingLocation') continue;
    const start = toIso(e.start);
    const end = toIso(e.end) ?? start;
    if (!start || !end || !e.id) continue;
    const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri;
    const m: Meeting = {
      id: e.id,
      title: e.summary || '(no title)',
      start,
      end,
      allDay: Boolean(e.start?.date && !e.start.dateTime),
      responseStatus: myResponse(e),
    };
    const joinUrl = e.hangoutLink ?? video ?? findJoinUrl(e.location, e.description);
    if (joinUrl) m.joinUrl = joinUrl;
    if (e.location) m.location = e.location;
    if (e.description) m.description = e.description.slice(0, 2000);
    if (e.htmlLink) m.htmlLink = e.htmlLink;
    if (e.attendees?.length) m.attendeeCount = e.attendees.length;
    const type = e.eventType ? EVENT_TYPES[e.eventType] : undefined;
    if (type) m.eventType = type;
    out.push(m);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Waits as long as Google asks, or doubles from the poll interval, capped. */
export class Backoff {
  until = 0;
  strikes = 0;

  active(now = Date.now()): boolean {
    return now < this.until;
  }

  limited(now: number, retryAfter: string | null, pollMs: number): number {
    const v = retryAfter?.trim();
    const told = v && /^\d+$/.test(v) ? Number(v) * 1000 : v && !Number.isNaN(Date.parse(v)) ? Math.max(0, Date.parse(v) - now) : null;
    const wait = told !== null ? Math.min(told, 6 * 3_600_000) : Math.min(3_600_000, pollMs * 2 ** this.strikes);
    this.strikes++;
    this.until = now + wait;
    return this.until;
  }

  clear(): void {
    this.until = 0;
    this.strikes = 0;
  }
}

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
const MAX_PAGES = 8;

/** Loads the primary calendar's events in a window, recurring ones expanded. */
export async function loadGoogleEvents(
  auth: GoogleAuth,
  from: Date,
  to: Date,
  opts: { pollMs: number; backoff: Backoff; fetchImpl?: typeof fetch },
): Promise<{ items: Meeting[]; calendarName: string }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (opts.backoff.active()) {
    throw new RetryLaterError(`Google asked Workbench to wait until ${new Date(opts.backoff.until).toLocaleTimeString()}.`, opts.backoff.until);
  }
  const get = async (url: string): Promise<Response> => {
    const headers = async () => ({ Authorization: `Bearer ${await auth.accessToken()}`, Accept: 'application/json' });
    let res = await fetchImpl(url, { headers: await headers() });
    if (res.status === 401) {
      auth.invalidate();
      res = await fetchImpl(url, { headers: await headers() });
    }
    return res;
  };
  const raw: ApiEvent[] = [];
  let calendarName = '';
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250' });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await get(`${GOOGLE_EVENTS_URL}?${params.toString()}`);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let reason = '';
      let message = '';
      try {
        const err = (JSON.parse(text) as { error?: { message?: string; errors?: { reason?: string }[] } }).error;
        reason = err?.errors?.[0]?.reason ?? '';
        message = err?.message ?? '';
      } catch {
        // Not JSON: say only the status.
      }
      if (res.status === 429 || (res.status === 403 && RATE_LIMIT_REASONS.has(reason))) {
        const until = opts.backoff.limited(Date.now(), res.headers.get('retry-after'), opts.pollMs);
        throw new RetryLaterError(`Google is rate-limiting the Calendar API until ${new Date(until).toLocaleTimeString()}.`, until);
      }
      throw new Error(`Google Calendar API returned ${res.status}${message ? `: “${message.slice(0, 200)}”` : ''}`);
    }
    const body = (await res.json()) as { summary?: string; items?: ApiEvent[]; nextPageToken?: string };
    calendarName ||= body.summary ?? '';
    raw.push(...(body.items ?? []));
    pageToken = body.nextPageToken;
    if (!pageToken) break;
  }
  opts.backoff.clear();
  return { items: mapApiEvents(raw), calendarName };
}
