import { mkdtemp, readFile, rm } from 'node:fs/promises';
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

async function make(launchd = false): Promise<App> {
  return buildApp({ port: PORT, dataDir: dir, secrets: new MemorySecrets(), webDist: path.join(dir, 'no-dist'), launchd, exit: () => exits++ });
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
  it('saves to settings.json and survives a restart', async () => {
    const r = await built.app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { host: HOST, origin: ORIGIN },
      payload: { tabs: { order: ['agents'], hidden: ['slack'] } },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().tabs.order[0]).toBe('agents');
    const onDisk = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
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
    expect((await post('/api/lights/test', { tab: 'todo', level: 'green' })).json().todo.green).toMatch(/Test light/);
    expect((await post('/api/lights/todo/ack')).json().todo.green).toBeNull();
    const acked = JSON.parse(await readFile(path.join(dir, 'lights.json'), 'utf8'));
    expect(acked.acked.todo).toHaveLength(1);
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

  it('refuses restart outside the LaunchAgent, and exits under it', async () => {
    const r = await built.app.inject({ method: 'POST', url: '/api/restart', headers: { host: HOST, origin: ORIGIN }, payload: {} });
    expect(r.statusCode).toBe(409);
    await built.app.close();
    built = await make(true);
    const ok = await built.app.inject({ method: 'POST', url: '/api/restart', headers: { host: HOST, origin: ORIGIN }, payload: {} });
    expect(ok.statusCode).toBe(200);
    await new Promise((res) => setTimeout(res, 200));
    expect(exits).toBe(1);
  });
});
