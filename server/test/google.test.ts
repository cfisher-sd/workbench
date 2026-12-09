import { describe, expect, it } from 'vitest';
import { Backoff, GOOGLE_REFRESH_TOKEN, GoogleAuth, loadGoogleEvents, mapApiEvents, parseClientFile, RetryLaterError, SignInAgainError } from '../src/google.ts';
import { MemorySecrets } from '../src/secrets.ts';

const CLIENT_FILE = JSON.stringify({ installed: { client_id: '123-abc.apps.googleusercontent.com', client_secret: 'shh' } });

type Call = { url: string; init?: RequestInit };

function fakeFetch(handler: (url: string, init?: RequestInit) => { status?: number; body: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const r = handler(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
  }) as typeof fetch;
  return { impl, calls };
}

describe('client file', () => {
  it('accepts a Desktop app client', () => {
    expect(parseClientFile(CLIENT_FILE)).toEqual({ clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'shh' });
  });

  it('explains what is wrong with other files, without quoting them', () => {
    expect(() => parseClientFile('not json')).toThrow(/not JSON/);
    expect(() => parseClientFile(JSON.stringify({ web: {} }))).toThrow(/Web application/);
    expect(() => parseClientFile(JSON.stringify({ installed: { client_id: 'x', client_secret: 'shh' } }))).toThrow(/missing/);
  });
});

describe('sign-in', () => {
  it('runs the PKCE flow and keeps the refresh token in the secret store', async () => {
    const secrets = new MemorySecrets();
    const { impl, calls } = fakeFetch(() => ({ body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } }));
    const auth = new GoogleAuth({ secrets, redirectUri: 'http://127.0.0.1:4646/oauth/google/callback', fetchImpl: impl });
    await auth.importClient(CLIENT_FILE);
    const url = new URL(await auth.startSignIn());
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/calendar.readonly');
    const state = url.searchParams.get('state')!;

    await expect(auth.finishSignIn({ code: 'c', state: 'forged' })).rejects.toThrow(/unknown or has expired/);
    await auth.finishSignIn({ code: 'c', state });
    expect(await secrets.get(GOOGLE_REFRESH_TOKEN)).toBe('rt');
    expect(String(calls[0]!.init?.body)).toContain('code_verifier=');
    // The same state can't be used twice.
    await expect(auth.finishSignIn({ code: 'c', state })).rejects.toThrow();
    expect((await auth.status()).signedIn).toBe(true);
  });

  it('asks to sign in again when Google rejects the refresh token', async () => {
    const secrets = new MemorySecrets();
    await secrets.set('google-oauth-client', JSON.stringify({ clientId: 'a.apps.googleusercontent.com', clientSecret: 's' }));
    await secrets.set(GOOGLE_REFRESH_TOKEN, 'old');
    const { impl } = fakeFetch(() => ({ status: 400, body: { error: 'invalid_grant' } }));
    const auth = new GoogleAuth({ secrets, redirectUri: 'x', fetchImpl: impl });
    await expect(auth.accessToken()).rejects.toBeInstanceOf(SignInAgainError);
    expect((await auth.status()).needsSignIn).toBe(true);
  });
});

describe('events', () => {
  it('maps API events, dropping cancelled and working-location ones', () => {
    const items = mapApiEvents([
      { id: 'a', summary: 'Standup', start: { dateTime: '2026-12-09T17:30:00Z' }, end: { dateTime: '2026-12-09T17:45:00Z' }, hangoutLink: 'https://meet.google.com/x', attendees: [{ self: true, responseStatus: 'accepted' }, {}] },
      { id: 'b', status: 'cancelled', start: { dateTime: '2026-12-09T18:00:00Z' }, end: { dateTime: '2026-12-09T19:00:00Z' } },
      { id: 'c', eventType: 'workingLocation', start: { date: '2026-12-09' }, end: { date: '2026-12-10' } },
      { id: 'd', summary: 'Focus', eventType: 'focusTime', start: { dateTime: '2026-12-09T19:00:00Z' }, end: { dateTime: '2026-12-09T21:00:00Z' } },
      { id: 'e', summary: 'Invite', start: { dateTime: '2026-12-09T22:00:00Z' }, end: { dateTime: '2026-12-09T23:00:00Z' }, attendees: [{ self: true, responseStatus: 'tentative' }, {}], location: 'https://zoom.us/j/9' },
    ]);
    expect(items.map((m) => m.id)).toEqual(['a', 'd', 'e']);
    expect(items[0]).toMatchObject({ responseStatus: 'accepted', joinUrl: 'https://meet.google.com/x', attendeeCount: 2 });
    expect(items[1]).toMatchObject({ eventType: 'focusTime', responseStatus: 'accepted' });
    expect(items[2]).toMatchObject({ responseStatus: 'tentative', joinUrl: 'https://zoom.us/j/9' });
  });

  it('follows pages, and backs off when rate-limited', async () => {
    const secrets = new MemorySecrets();
    await secrets.set('google-oauth-client', JSON.stringify({ clientId: 'a.apps.googleusercontent.com', clientSecret: 's' }));
    await secrets.set(GOOGLE_REFRESH_TOKEN, 'rt');
    let limited = false;
    const { impl } = fakeFetch((url) => {
      if (url.includes('oauth2')) return { body: { access_token: 'at', expires_in: 3600 } };
      if (limited) return { status: 429, body: {}, headers: { 'retry-after': '120' } };
      if (url.includes('pageToken=p2')) return { body: { items: [{ id: 'b', start: { dateTime: '2026-12-09T20:00:00Z' }, end: { dateTime: '2026-12-09T21:00:00Z' } }] } };
      return { body: { summary: 'me@example.com', nextPageToken: 'p2', items: [{ id: 'a', start: { dateTime: '2026-12-09T19:00:00Z' }, end: { dateTime: '2026-12-09T19:30:00Z' } }] } };
    });
    const auth = new GoogleAuth({ secrets, redirectUri: 'x', fetchImpl: impl });
    const backoff = new Backoff();
    const r = await loadGoogleEvents(auth, new Date(), new Date(), { pollMs: 180_000, backoff, fetchImpl: impl });
    expect(r.items.map((m) => m.id)).toEqual(['a', 'b']);
    expect(r.calendarName).toBe('me@example.com');
    limited = true;
    await expect(loadGoogleEvents(auth, new Date(), new Date(), { pollMs: 180_000, backoff, fetchImpl: impl })).rejects.toBeInstanceOf(RetryLaterError);
    expect(backoff.active()).toBe(true);
  });
});
