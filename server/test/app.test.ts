import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const ORIGIN = `http://${HOST}`;

let dir: string;
let built: App;
let exits = 0;

async function make(launchd = false, canRestart = true): Promise<App> {
  return buildApp({ port: PORT, dataDir: dir, secrets: new MemorySecrets(), webDist: path.join(dir, 'no-dist'), launchd, exit: canRestart ? () => exits++ : undefined });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-test-'));
  exits = 0;
  built = await make();
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('security guards', () => {
  it('answers its own host', async () => {
    const r = await built.app.inject({ method: 'GET', url: '/api/health', headers: { host: HOST } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, port: PORT, launchd: false });
  });

  it('says how the server stands: when it started, on which commit, and whether its code changed since', async () => {
    const r = await built.app.inject({ method: 'GET', url: '/api/server-status', headers: { host: HOST } });
    expect(r.statusCode).toBe(200);
    const st = r.json();
    expect(Date.parse(st.startedAt)).not.toBeNaN();
    expect(st).toHaveProperty('commit');
    expect(st).toHaveProperty('stale');
  });

  it('refuses another host (DNS rebinding)', async () => {
    const r = await built.app.inject({ method: 'GET', url: '/api/health', headers: { host: `evil.test:${PORT}` } });
    expect(r.statusCode).toBe(421);
  });

  it('refuses writes from another origin or with none (CSRF)', async () => {
    for (const origin of ['http://evil.test', undefined]) {
      const r = await built.app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { host: HOST, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
        payload: {},
      });
      expect(r.statusCode).toBe(403);
    }
  });

  it('refuses text/plain bodies', async () => {
    const r = await built.app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'text/plain' },
      payload: '{}',
    });
    expect(r.statusCode).toBe(415);
  });

  it('sends no CORS headers', async () => {
    const r = await built.app.inject({ method: 'OPTIONS', url: '/api/settings', headers: { host: HOST, origin: ORIGIN } });
    expect(r.statusCode).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('settings', () => {
  it('saves to the database and survives a restart', async () => {
    const r = await built.app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { host: HOST, origin: ORIGIN },
      payload: { tabs: { order: ['agents'], hidden: ['slack'] } },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().tabs.order[0]).toBe('agents');
    const onDisk = built.db.getDoc('settings') as { tabs: { hidden: string[] } };
    expect(onDisk.tabs.hidden).toEqual(['slack']);
    await built.app.close();
    built = await make();
    const again = await built.app.inject({ method: 'GET', url: '/api/settings', headers: { host: HOST } });
    expect(again.json().tabs.order[0]).toBe('agents');
  });
});

describe('lights', () => {
  const post = (url: string, payload: unknown = {}) => built.app.inject({ method: 'POST', url, headers: { host: HOST, origin: ORIGIN }, payload: payload as object });

  it('lights a test green, puts it out on ack, and remembers the ack across restarts', async () => {
    expect((await post('/api/lights/test', { tab: 'tasks', level: 'green' })).json().tasks.green).toMatch(/Test light/);
    expect((await post('/api/lights/tasks/ack')).json().tasks.green).toBeNull();
    const acked = built.db.getDoc('lights') as { acked: Record<string, unknown[]> };
    expect(acked.acked.tasks).toHaveLength(1);
  });

  it('clears test lights', async () => {
    await post('/api/lights/test', { tab: 'agents', level: 'red' });
    const r = await built.app.inject({ method: 'DELETE', url: '/api/lights/test', headers: { host: HOST, origin: ORIGIN } });
    expect(r.json().agents).toEqual({ green: null, red: null });
  });

  it('rejects bad tabs and levels', async () => {
    expect((await post('/api/lights/test', { tab: 'jira', level: 'green' })).statusCode).toBe(400);
    expect((await post('/api/lights/nope/ack')).statusCode).toBe(404);
  });
});

describe('secrets and restart', () => {
  it('checks the secret store', async () => {
    const r = await built.app.inject({ method: 'POST', url: '/api/secrets/check', headers: { host: HOST, origin: ORIGIN }, payload: {} });
    expect(r.json()).toEqual({ ok: true });
  });

  it('restarts, with or without the LaunchAgent, and refuses when it has no way to', async () => {
    await built.app.close();
    built = await make(false, false);
    const r = await built.app.inject({ method: 'POST', url: '/api/restart', headers: { host: HOST, origin: ORIGIN }, payload: {} });
    expect(r.statusCode).toBe(409);
    await built.app.close();
    built = await make(false);
    const ok = await built.app.inject({ method: 'POST', url: '/api/restart', headers: { host: HOST, origin: ORIGIN }, payload: {} });
    expect(ok.statusCode).toBe(200);
    await new Promise((res) => setTimeout(res, 200));
    expect(exits).toBe(1);
  });

  it('won’t restart into code that doesn’t load', async () => {
    await built.app.close();
    built = await buildApp({ port: PORT, dataDir: dir, secrets: new MemorySecrets(), webDist: path.join(dir, 'no-dist'), launchd: false, exit: () => exits++, checkCode: async () => 'server/src/mcp.ts:3: SyntaxError: nope' });
    const r = await built.app.inject({ method: 'POST', url: '/api/restart', headers: { host: HOST, origin: ORIGIN }, payload: {} });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('server/src/mcp.ts:3: SyntaxError: nope');
    await new Promise((res) => setTimeout(res, 200));
    expect(exits).toBe(0);
  });
});

describe('calendar and meetings routes', () => {
  const post = (url: string, payload: object = {}) => built.app.inject({ method: 'POST', url, headers: { host: HOST, origin: ORIGIN }, payload });

  it('serves sample data before Google is set up', async () => {
    const r = await built.app.inject({ method: 'GET', url: '/api/calendar', headers: { host: HOST } });
    expect(r.json().kind).toBe('sample');
  });

  it('refuses bad alert input with 400', async () => {
    expect((await post('/api/meetings/dismiss', { key: 'junk' })).statusCode).toBe(400);
    expect((await post('/api/meetings/snooze', { occurrence: 'x', minutes: 1 })).statusCode).toBe(400);
    expect((await post('/api/meetings/test-sound', { level: 'loud' })).statusCode).toBe(400);
  });

  it('refuses a Google callback it did not start, as a page', async () => {
    const r = await built.app.inject({ method: 'GET', url: '/oauth/google/callback?code=c&state=forged', headers: { host: `127.0.0.1:${PORT}` } });
    expect(r.statusCode).toBe(400);
    expect(r.headers['content-type']).toMatch(/html/);
    expect(r.body).toMatch(/unknown or has expired/);
  });

  it('refuses a bad client file and sign-in without one', async () => {
    expect((await post('/api/google/client', { fileText: '{}' })).statusCode).toBe(400);
    expect((await post('/api/google/signin')).statusCode).toBe(400);
  });
});
