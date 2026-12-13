import { mkdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/db.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4994;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let built: App;
const make = () => buildApp({ port: PORT, dataDir: dir, secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false });
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-envs-'));
  for (const d of ['cube', 'cube2', 'app']) mkdirSync(path.join(dir, d));
  built = await make();
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('project environments', () => {
  it('keeps a project’s environments in its folder, makes them the checkouts, and keeps a checkout to one project', async () => {
    const snap = (await call('POST', '/api/items', { kind: 'project', title: 'Snap' })).json();
    const fire = (await call('POST', '/api/items', { kind: 'project', title: 'Fire' })).json();
    expect((await call('GET', `/api/projects/${snap.id}/environments`)).json()).toMatchObject({ projectTitle: 'Snap', environments: [] });

    const envs = [
      { type: 'unity', name: 'cube', path: path.join(dir, 'cube'), unityProject: 'CubeUnity' },
      { type: 'unity', name: 'cube2', path: path.join(dir, 'cube2') },
      { type: 'worktrees', from: 'cube2', limit: 2 },
    ];
    const saved = (await call('PUT', `/api/projects/${snap.id}/environments`, { environments: envs })).json();
    expect(saved.environments.map((e: { id: string }) => e.id)).toEqual(['cube', 'cube2', 'cube2-worktrees']);
    const file = readFileSync(path.join(dir, 'projects', 'Snap', 'environments.md'), 'utf8');
    expect(file).toContain(`  - id: cube\n    type: unity\n    path: ${path.join(dir, 'cube')}\n    unity: CubeUnity\n`);
    const repos = (await call('GET', '/api/settings')).json().agents.repos;
    expect(repos.map((r: { id: string; projectId: string; hostsWorktrees: boolean; worktreeLimit: number }) => [r.id, r.projectId === snap.id, r.hostsWorktrees, r.worktreeLimit])).toEqual([
      ['cube', true, false, 0],
      ['cube2', true, true, 2],
    ]);

    // Fire can't have Snap's checkout, under any name.
    const clash = await call('PUT', `/api/projects/${fire.id}/environments`, { environments: [{ type: 'web', name: 'mine', path: path.join(dir, 'cube') }] });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toMatch(/already Snap’s cube/);
    expect((await call('PUT', `/api/projects/${fire.id}/environments`, { environments: [{ type: 'web', path: 'not/absolute' }] })).statusCode).toBe(400);
    // Saving settings doesn't save checkouts into them.
    const settings = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...settings, agents: { ...settings.agents, repos: [] } });
    expect((await call('GET', '/api/settings')).json().agents.repos).toHaveLength(2);
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/settings')).json().agents.repos).toHaveLength(2);
  });

  it('moves checkouts from Settings into projects once: Workbench’s own into a project of its own', async () => {
    const snap = (await call('POST', '/api/items', { kind: 'project', title: 'Snap' })).json();
    await built.app.close();
    const repo = (id: string, extra: object = {}) => ({ id, name: id, path: path.join(dir, id), hostsWorktrees: false, base: 'main', branchPrefix: 'me/', sparse: false, defaultDirs: [], presets: [], unityProject: 'CubeUnity', serverProject: '', ...extra });
    const db = Db.open(dir);
    const doc = (db.getDoc('settings') ?? {}) as { agents?: object };
    db.setDoc('settings', { ...doc, agents: { ...doc.agents, repos: [repo('cube2', { hostsWorktrees: true, sparse: true, defaultDirs: ['Backend'] }), repo('cube'), { ...repo('own', { unityProject: '', hostsWorktrees: true }), path: process.cwd() }] } });
    db.close();

    built = await make();
    const snapEnvs = (await call('GET', `/api/projects/${snap.id}/environments`)).json().environments;
    expect(snapEnvs.map((e: { id: string; type: string }) => [e.id, e.type])).toEqual([
      ['cube2', 'unity'],
      ['cube2-worktrees', 'worktrees'],
      ['cube', 'unity'],
    ]);
    const items = (await call('GET', '/api/items')).json();
    const wb = items.find((i: { title: string }) => i.title === 'Workbench');
    expect(wb).toMatchObject({ kind: 'project', setup: { tickets: 'none' } });
    expect((await call('GET', `/api/projects/${wb.id}/environments`)).json().environments).toEqual([
      expect.objectContaining({ id: 'own', type: 'web', url: `http://localhost:${PORT}` }),
    ]);
    // Once: the next start moves nothing more.
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/items')).json().filter((i: { title: string }) => i.title === 'Workbench')).toHaveLength(1);
    expect((await call('GET', '/api/settings')).json().agents.repos.map((r: { id: string }) => r.id)).toEqual(['cube2', 'cube', 'own']);
  });
});
