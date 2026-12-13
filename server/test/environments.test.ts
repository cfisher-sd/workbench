import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Repo } from '../../shared/agents.ts';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';
import { useRepos } from './envs.ts';

// Environments: a checkout runs its server from Rider's run configurations, and its server can be
// stopped whoever started it. The "server" here is node idling (a copied system binary won't run), and
// dotnet a stand-in that logs.

const PORT = 4996;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let repoDir: string;
let built: App;
let opened: string[];
let others: ChildProcess[];
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const until = async (ok: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
};
const env = async () => (await call('GET', '/api/environments')).json()[0];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'wb-env-'));
  repoDir = path.join(dir, 'cube');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'dotnet'), `#!/bin/sh\necho "built $*" >> ${JSON.stringify(path.join(dir, 'dotnet.log'))}\n`, { mode: 0o755 });
  const out = path.join(repoDir, 'Backend', 'Services', 'App', 'bin');
  mkdirSync(out, { recursive: true });
  symlinkSync(process.execPath, path.join(out, 'App'));
  writeFileSync(path.join(out, 'idle.js'), 'setInterval(() => {}, 1000);\n');
  mkdirSync(path.join(repoDir, 'Backend', '.run'));
  const conf = (name: string, extra = '') => `<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="${name}" type="DotNetProject" factoryName=".NET Project">
    <option name="EXE_PATH" value="$PROJECT_DIR$/Services/App/bin/App" />
    <option name="PROGRAM_PARAMETERS" value="idle.js" />
    <option name="WORKING_DIRECTORY" value="$PROJECT_DIR$/Services/App/bin" />
    <option name="PASS_PARENT_ENVS" value="1" />
    <envs><env name="PATH" value="${bin}:/usr/bin:/bin" /></envs>
    ${extra}
    <option name="PROJECT_PATH" value="$PROJECT_DIR$/Services/App/App.csproj" />
  </configuration>
</component>`;
  writeFileSync(path.join(repoDir, 'Backend', '.run', 'App.run.xml'), conf('App'));
  writeFileSync(path.join(repoDir, 'Backend', '.run', 'Shop.run.xml'), conf('App (Shop)', '<option name="ENV_FILE_PATHS" value="$PROJECT_DIR$/ShopServices/.env.local" />'));
  writeFileSync(path.join(repoDir, 'Backend', 'App.sln'), '');
  execFileSync('git', ['init', '-q', '-b', 'main', repoDir]);
  opened = [];
  others = [];
  built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, openSolution: async (f) => (opened.push(f), 'Rider'), settleMs: 300 });
  await useRepos(call, [{ id: 'cube', name: 'cube', path: repoDir, hostsWorktrees: false, serverProject: 'Backend/App.sln' }]);
});

afterEach(async () => {
  for (const p of others) p.kill('SIGKILL');
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('environments', () => {
  it('runs its tests in a terminal, says how they went, and keeps what they printed', async () => {
    expect((await env()).tests).toEqual({ command: 'dotnet test Backend/App.sln', run: null });
    await useRepos(call, [{ id: 'cube', name: 'cube', path: repoDir, hostsWorktrees: false, serverProject: 'Backend/App.sln', test: 'echo "3 passed, 1 failed"; exit 2' }]);
    const run = (await call('POST', '/api/environments/cube/tests')).json();
    expect(run).toMatchObject({ command: 'echo "3 passed, 1 failed"; exit 2', live: true });
    expect((await call('POST', '/api/environments/cube/tests')).statusCode).toBe(409);
    await until(async () => (await env()).tests.run.live === false);
    expect((await env()).tests.run).toMatchObject({ id: run.id, exitCode: 2 });
    expect((await call('GET', '/api/environments/cube/tests/output')).json().text).toContain('3 passed, 1 failed');
  });

  it('says which branches a detached checkout is at the tip of', async () => {
    const g = (...a: string[]) => execFileSync('git', ['-C', repoDir, ...a], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    g('commit', '-q', '--allow-empty', '-m', 'one');
    expect(await env()).toMatchObject({ branch: 'main', detached: false, heads: [] });
    g('branch', 'cfish/snap-1-fix');
    g('switch', '-q', '--detach', 'cfish/snap-1-fix');
    // Git's state is kept for a few seconds.
    await new Promise((r) => setTimeout(r, 5100));
    const e = await env();
    expect(e.detached).toBe(true);
    expect([...e.heads].sort()).toEqual(['cfish/snap-1-fix', 'main']);
  }, 15_000);

  it('lists a checkout with its run configurations, runs its server, and stops it', async () => {
    const e = await env();
    expect(e).toMatchObject({ id: 'cube', name: 'cube', branch: 'main', solution: 'Backend/App.sln', configs: ['App', 'App (Shop)'], server: null, runs: [], unity: null });

    const run = await call('POST', '/api/environments/cube/server', { config: 'App' });
    expect(run.statusCode).toBe(200);
    expect(run.json()).toMatchObject({ config: 'App', live: true, endedAt: null });
    await until(async () => (await env()).server !== null);
    const up = await env();
    expect(up.server).toMatchObject({ by: 'workbench', exe: path.join(repoDir, 'Backend/Services/App/bin/App') });
    // It was built first, as Rider does.
    expect(execFileSync('cat', [path.join(dir, 'dotnet.log')], { encoding: 'utf8' })).toContain(`built build ${path.join(repoDir, 'Backend/Services/App/App.csproj')} -c Debug`);
    // One server at a time: they share ports.
    const again = await call('POST', '/api/environments/cube/server', { config: 'App' });
    expect(again.statusCode).toBe(409);

    expect((await call('POST', '/api/environments/cube/server/stop')).json()).toEqual({ ok: true });
    await until(async () => (await env()).runs[0].live === false);
    const down = await env();
    expect(down.server).toBeNull();
    expect(down.runs[0]).toMatchObject({ config: 'App', live: false });
    expect(down.runs[0].endedAt).not.toBeNull();
  });

  it('restarts its server by itself when its code or content changes, or an agent takes it, not for noise', async () => {
    const g = (...args: string[]) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    mkdirSync(path.join(repoDir, 'data'));
    writeFileSync(path.join(repoDir, 'data', 'cards.json'), '{"a":1}\n');
    writeFileSync(path.join(repoDir, '.gitignore'), '*.log\nbin/\n');
    g('add', '.gitignore', 'data', 'Backend/App.sln');
    g('commit', '-q', '-m', 'first');
    await call('POST', '/api/environments/cube/server', { config: 'App' });
    await until(async () => (await env()).server !== null);
    const runs = async () => (await env()).runs.length;
    expect(await runs()).toBe(1);

    // Noise: build output and logs (and files changed back as they were) don't restart it.
    writeFileSync(path.join(repoDir, 'Backend', 'Services', 'App', 'bin', 'out.dll'), 'x');
    writeFileSync(path.join(repoDir, 'server.log'), 'hello\n');
    writeFileSync(path.join(repoDir, 'data', 'cards.json'), '{"a":1}\n');
    await new Promise((r) => setTimeout(r, 1200));
    expect(await runs()).toBe(1);
    expect((await env()).autoRestart).toBeNull();

    // Content changes: restarted, with the configuration it ran.
    writeFileSync(path.join(repoDir, 'data', 'cards.json'), '{"a":2}\n');
    await until(async () => (await runs()) === 2);
    await until(async () => (await env()).server !== null);
    expect((await env()).autoRestart).toMatchObject({ why: 'its code or content changed', error: null });
    expect((await env()).runs[0]).toMatchObject({ config: 'App', live: true });

    // An agent taking it: restarted whatever changed.
    built.environments.schedule('cube', 'SNAP-1’s agent took it', { force: true });
    await until(async () => (await runs()) === 3);
    expect((await env()).autoRestart).toMatchObject({ why: 'SNAP-1’s agent took it', error: null });
    await call('POST', '/api/environments/cube/server/stop');
    await until(async () => (await env()).runs[0].live === false);
  });

  it('lists lingering changes in groups, throws away the ones picked (saved first), and brings them back', async () => {
    const g = (...args: string[]) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    const fonts = path.join(repoDir, 'Unity', 'Assets', 'Fonts');
    mkdirSync(fonts, { recursive: true });
    writeFileSync(path.join(fonts, 'Body SDF.asset'), 'glyphs: []\n');
    writeFileSync(path.join(fonts, 'Body.mat'), 'm_Name: Body\n  m_CustomRenderQueue: -1\n');
    writeFileSync(path.join(fonts, 'Strings Shared Data.asset'), 'keys: []\n');
    writeFileSync(path.join(repoDir, 'Backend', 'Game.cs'), 'class Game {}\n');
    g('add', '.');
    g('commit', '-q', '-m', 'first');
    await useRepos(call, [{ id: 'cube', name: 'cube', path: repoDir, hostsWorktrees: false, serverProject: 'Backend/App.sln', unityProject: 'Unity' }]);
    // What Unity does as it runs, and an edit of yours.
    writeFileSync(path.join(fonts, 'Body SDF.asset'), 'glyphs: [a, b]\n');
    writeFileSync(path.join(fonts, 'Body.mat'), 'm_Name: Body\n  m_CustomRenderQueue: 3008\n');
    writeFileSync(path.join(fonts, 'Strings Shared Data.asset'), 'keys: [x]\n');
    writeFileSync(path.join(repoDir, 'Backend', 'Game.cs'), 'class Game { int score; }\n');
    writeFileSync(path.join(repoDir, 'new.txt'), 'untracked\n');

    const l = (await call('GET', '/api/environments/cube/lingering')).json();
    expect(l).toMatchObject({ envId: 'cube', branch: 'main', holder: null, discarded: [] });
    expect(l.files.map((f: { path: string; kind: string }) => [f.path, f.kind])).toEqual([
      ['Backend/Game.cs', 'work'],
      ['Unity/Assets/Fonts/Body SDF.asset', 'noise'],
      ['Unity/Assets/Fonts/Body.mat', 'noise'],
      ['Unity/Assets/Fonts/Strings Shared Data.asset', 'unsure'],
    ]);
    expect((await call('GET', `/api/environments/cube/lingering/diff?file=${encodeURIComponent('Unity/Assets/Fonts/Body.mat')}`)).json().text).toContain('+  m_CustomRenderQueue: 3008');
    // Only files with lingering changes.
    expect((await call('POST', '/api/environments/cube/discard', { files: ['new.txt'] })).statusCode).toBe(400);

    const thrown = (await call('POST', '/api/environments/cube/discard', { files: ['Unity/Assets/Fonts/Body SDF.asset', 'Unity/Assets/Fonts/Body.mat'] })).json();
    expect(thrown).toMatchObject({ branch: 'main', files: ['Unity/Assets/Fonts/Body SDF.asset', 'Unity/Assets/Fonts/Body.mat'] });
    const after = (await call('GET', '/api/environments/cube/lingering')).json();
    expect(after.files.map((f: { path: string }) => f.path)).toEqual(['Backend/Game.cs', 'Unity/Assets/Fonts/Strings Shared Data.asset']);
    expect(after.discarded).toHaveLength(1);
    expect(execFileSync('cat', [path.join(fonts, 'Body SDF.asset')], { encoding: 'utf8' })).toBe('glyphs: []\n');
    expect(execFileSync('cat', [path.join(repoDir, 'new.txt')], { encoding: 'utf8' })).toBe('untracked\n');

    expect((await call('POST', '/api/environments/cube/restore', { name: thrown.name })).json()).toEqual({ ok: true });
    expect(execFileSync('cat', [path.join(fonts, 'Body SDF.asset')], { encoding: 'utf8' })).toBe('glyphs: [a, b]\n');
    expect((await call('GET', '/api/environments/cube/lingering')).json().discarded).toEqual([]);
  });

  it('stops a server something else started (Rider, say), and says what a configuration needs', async () => {
    const exe = path.join(repoDir, 'Backend/Services/App/bin/App');
    const p = spawn(exe, ['idle.js'], { stdio: 'ignore', cwd: path.dirname(exe) });
    others.push(p);
    await until(async () => (await env()).server !== null);
    expect((await env()).server).toMatchObject({ by: 'other', pid: p.pid });
    expect((await call('POST', '/api/environments/cube/server', { config: 'App' })).json().error).toMatch(/cube's server is running/);
    await call('POST', '/api/environments/cube/server/stop');
    await until(async () => (await env()).server === null);
    expect(p.signalCode).toBe('SIGTERM');

    const shop = await call('POST', '/api/environments/cube/server', { config: 'App (Shop)' });
    expect(shop.statusCode).toBe(400);
    expect(shop.json().error).toMatch(/run-local\.sh/);
    expect((await call('POST', '/api/environments/cube/rider')).json()).toEqual({ app: 'Rider' });
    expect(opened).toEqual([path.join(repoDir, 'Backend/App.sln')]);
  });
});
