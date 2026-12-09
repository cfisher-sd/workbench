import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };

let dir: string;
let built: App;

const make = () => buildApp({ port: PORT, dataDir: dir, secrets: new MemorySecrets(), webDist: path.join(dir, 'no-dist'), launchd: false });
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-items-'));
  built = await make();
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('work items API', () => {
  it('adds, edits, completes, reopens and deletes an item, and keeps it across restarts', async () => {
    const added = (await call('POST', '/api/work-items', { title: ' Week numbers ', details: 'On Calendar', page: 'Calendar' })).json();
    expect(added).toMatchObject({ title: 'Week numbers', details: 'On Calendar', page: 'Calendar', status: 'open', doneAt: null });

    const edited = (await call('PUT', `/api/work-items/${added.id}`, { title: 'ISO week numbers' })).json();
    expect(edited.title).toBe('ISO week numbers');
    expect(edited.details).toBe('On Calendar');

    const done = (await call('PUT', `/api/work-items/${added.id}`, { status: 'done' })).json();
    expect(done.status).toBe('done');
    expect(done.doneAt).toBeTruthy();
    expect((await call('PUT', `/api/work-items/${added.id}`, { status: 'open' })).json().doneAt).toBeNull();

    const onDisk = JSON.parse(await readFile(path.join(dir, 'work-items.json'), 'utf8'));
    expect(onDisk.items).toHaveLength(1);
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/work-items')).json()[0].title).toBe('ISO week numbers');

    expect((await call('DELETE', `/api/work-items/${added.id}`)).statusCode).toBe(200);
    expect((await call('GET', '/api/work-items')).json()).toEqual([]);
  });

  it('puts new and reopened items at the bottom of the open list, and moves them', async () => {
    const a = (await call('POST', '/api/work-items', { title: 'A' })).json();
    const b = (await call('POST', '/api/work-items', { title: 'B' })).json();
    await call('PUT', `/api/work-items/${a.id}`, { status: 'done' });
    await call('POST', '/api/work-items', { title: 'C' });
    await call('PUT', `/api/work-items/${a.id}`, { status: 'open' });
    const titles = async () => (await call('GET', '/api/work-items')).json().map((i: { title: string }) => i.title);
    expect(await titles()).toEqual(['B', 'C', 'A']);
    await call('POST', `/api/work-items/${a.id}/move`, { delta: -2 });
    expect(await titles()).toEqual(['A', 'B', 'C']);
    expect((await call('POST', `/api/work-items/${b.id}/move`, { delta: 'up' })).statusCode).toBe(400);
  });

  it('refuses empty titles, unknown ids, bad statuses and cross-site writes', async () => {
    expect((await call('POST', '/api/work-items', { title: '   ' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/work-items/nope', { title: 'X' })).statusCode).toBe(404);
    const a = (await call('POST', '/api/work-items', { title: 'A' })).json();
    expect((await call('PUT', `/api/work-items/${a.id}`, { status: 'maybe' })).statusCode).toBe(400);
    const csrf = await built.app.inject({ method: 'POST', url: '/api/work-items', headers: { host: HOST, origin: 'http://evil.test' }, payload: { title: 'X' } });
    expect(csrf.statusCode).toBe(403);
  });
});
