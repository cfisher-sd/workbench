import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Repo } from '../../shared/agents.ts';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';
import { useRepos } from './envs.ts';

// Switching a checkout's branch by hand: Workbench notices (HEAD settles first), deals with the agent
// holding the checkout by what it's doing, and asks before restarting the server there. Its own
// switches (an agent starting or moving in) don't count.

const PORT = 4993;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let host: string;
let built: App;
let notices: { title: string; body: string }[];
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const env = async () => (await call('GET', '/api/environments')).json()[0];
const answer = (a: string) => call('POST', '/api/environments/cube2/switch', { answer: a });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await sleep(50);
  }
}

const repo = (extra: Partial<Repo> = {}) => ({ id: 'cube2', name: 'cube2', path: host, hostsWorktrees: true, base: 'main', branchPrefix: 'cfish/', serverProject: 'Backend/App.sln', agentBranch: 'new' as const, ...extra });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'wb-switch-'));
  host = path.join(dir, 'cube2');
  const origin = path.join(dir, 'origin');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'dotnet'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // A server solution with a run configuration whose program is node idling (bin/ isn't tracked).
  mkdirSync(path.join(origin, 'Backend', '.run'), { recursive: true });
  writeFileSync(path.join(origin, 'README.md'), 'root\n');
  writeFileSync(path.join(origin, '.gitignore'), 'bin/\n');
  writeFileSync(path.join(origin, 'Backend', 'App.sln'), '');
  writeFileSync(
    path.join(origin, 'Backend', '.run', 'App.run.xml'),
    `<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="App" type="DotNetProject" factoryName=".NET Project">
    <option name="EXE_PATH" value="$PROJECT_DIR$/Services/App/bin/App" />
    <option name="PROGRAM_PARAMETERS" value="idle.js" />
    <option name="WORKING_DIRECTORY" value="$PROJECT_DIR$/Services/App/bin" />
    <option name="PASS_PARENT_ENVS" value="1" />
    <envs><env name="PATH" value="${bin}:/usr/bin:/bin" /></envs>
    <option name="PROJECT_PATH" value="$PROJECT_DIR$/Services/App/App.csproj" />
  </configuration>
</component>`,
  );
  git(dir, 'init', '-q', '-b', 'main', origin);
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'first');
  git(origin, 'branch', 'other');
  git(dir, 'clone', '-q', origin, host);
  git(host, 'branch', 'other', 'origin/other');
  for (const k of ['user.name', 'user.email']) git(host, 'config', k, 't');
  const out = path.join(host, 'Backend', 'Services', 'App', 'bin');
  mkdirSync(out, { recursive: true });
  symlinkSync(process.execPath, path.join(out, 'App'));
  writeFileSync(path.join(out, 'idle.js'), 'setInterval(() => {}, 1000);\n');
  // Stands in for claude: echoes each line typed into it.
  const fakeClaude = path.join(dir, 'fake-claude');
  writeFileSync(fakeClaude, '#!/bin/sh\necho "FAKE $*"\nwhile read line; do echo "got:$line"; done\n', { mode: 0o755 });
  notices = [];
  built = await buildApp({
    port: PORT,
    dataDir: path.join(dir, 'data'),
    secrets: new MemorySecrets(),
    webDist: path.join(dir, 'none'),
    launchd: false,
    claudeBin: fakeClaude,
    claudeProjects: path.join(dir, 'claude-projects'),
    settleMs: 300,
    headSettleMs: 200,
    notify: async (n) => void notices.push({ title: n.title, body: n.body }),
    // Moving an agent in opens the solution and Unity: never the real ones in a test.
    openSolution: async () => 'Rider',
    openUnity: async () => ({ version: 'test', already: true }),
  });
  const settings = (await call('GET', '/api/settings')).json();
  await call('PUT', '/api/settings', { ...settings, agents: { ...settings.agents, permissionMode: 'auto' } });
  await useRepos(call, [repo()]);
  // Looked at once, so its HEAD is watched.
  await env();
  await sleep(100);
});

afterEach(async () => {
  await built.agents.settled();
  if ((await env())?.server) await call('POST', '/api/environments/cube2/server/stop');
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

/** An agent started in cube2 (Workbench switches it to the agent's branch), Claude running. */
async function agentIn(ticket: string): Promise<{ id: string; branch: string; hook: (event: string, body?: object) => Promise<unknown> }> {
  const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Caret', ticket, inPlace: 'cube2' })).json();
  await built.agents.settled();
  expect(built.agents.get(s.id)).toMatchObject({ inPlace: true, terminal: true });
  const settingsFile = readFileSync(path.join(dir, 'data', 'sessions', s.id, 'claude-settings.json'), 'utf8');
  const token = /X-Workbench-Token: ([0-9a-f]+)/.exec(settingsFile)![1]!;
  const hook = (event: string, body: object = {}) => built.app.inject({ method: 'POST', url: `/api/agents/hooks/${s.id}/${event}`, headers: { ...headers, 'x-workbench-token': token }, payload: body });
  return { id: s.id, branch: s.branch, hook };
}

describe('a branch switched by hand', () => {
  it('ignores Workbench’s own switches: an agent starting in the checkout, and Resume letting go of its branch', async () => {
    const a = await agentIn('SNAP-1');
    expect(git(host, 'branch', '--show-current').trim()).toBe(a.branch);
    await sleep(600);
    expect((await env()).switched).toBeNull();
    expect(built.agents.get(a.id).inPlace).toBe(true);

    // Parked, then resumed into a worktree: the checkout is detached where the branch was, by Workbench.
    await call('POST', `/api/agents/sessions/${a.id}/park`, { closeClaude: true });
    await call('POST', `/api/agents/sessions/${a.id}/start`);
    await built.agents.settled();
    expect(git(host, 'branch', '--show-current').trim()).toBe('');
    await sleep(600);
    expect((await env()).switched).toBeNull();
    expect(notices).toEqual([]);
    await call('POST', `/api/agents/sessions/${a.id}/close`);
  });

  it('releases an agent whose Claude is closed, and offers it back in when you switch onto its branch', async () => {
    const a = await agentIn('SNAP-2');
    await call('POST', `/api/agents/sessions/${a.id}/close`);
    await until(() => built.agents.get(a.id).terminal === false);

    git(host, 'switch', '-q', 'main');
    await until(() => built.agents.get(a.id).inPlace === false);
    expect(built.agents.get(a.id)).toMatchObject({ parked: true, activityNote: 'Left cube2: you switched it to main.' });
    // Nothing in the checkout changed.
    expect(git(host, 'branch', '--show-current').trim()).toBe('main');
    await until(async () => (await env()).switched !== null);
    expect((await env()).switched).toMatchObject({ from: a.branch, to: 'main', server: null, agent: { sessionId: a.id, name: 'SNAP-2', outcome: 'released', files: [] }, moveBack: null });
    expect(notices).toEqual([{ title: `You switched cube2 from ${a.branch} to main.`, body: 'SNAP-2’s agent: its Claude was closed, so it’s parked.' }]);

    // Back onto its branch: offered back in; moving it clears that.
    git(host, 'switch', '-q', a.branch);
    await until(async () => (await env()).switched?.moveBack != null);
    expect((await env()).switched).toMatchObject({ from: 'main', to: a.branch, agent: null, moveBack: { sessionId: a.id, name: 'SNAP-2' } });
    expect((await call('POST', `/api/agents/sessions/${a.id}/move-in`, { repoId: 'cube2' })).statusCode).toBe(200);
    expect(built.agents.get(a.id)).toMatchObject({ inPlace: true, parked: false });
    expect((await env()).switched).toBeNull();
  });

  it('closes an idle agent’s Claude and releases it, naming the uncommitted files that came along', async () => {
    const a = await agentIn('SNAP-3');
    await a.hook('Stop');
    expect(built.agents.get(a.id).activity).toBe('idle');
    writeFileSync(path.join(host, 'README.md'), 'half done\n');

    git(host, 'switch', '-q', 'other');
    await until(() => built.agents.get(a.id).inPlace === false);
    expect(built.agents.get(a.id)).toMatchObject({ parked: true, terminal: false });
    expect(built.agents.get(a.id).activityNote).toBe('Left cube2: you switched it to other. 1 uncommitted file came along with the switch (README.md); they’re in cube2’s lingering changes.');
    await until(async () => (await env()).switched !== null);
    expect((await env()).switched.agent).toEqual({ sessionId: a.id, name: 'SNAP-3', outcome: 'closed-and-released', files: ['README.md'] });
    // Dismissed, it goes.
    expect((await answer('dismiss')).json()).toEqual({ switched: null });
    expect((await env()).switched).toBeNull();
  });

  it('only warns about a working agent: Switch back puts the checkout back, Park it parks it once its turn ends', async () => {
    const a = await agentIn('SNAP-4');
    await a.hook('PostToolUse');
    git(host, 'switch', '-q', 'main');
    await until(async () => (await env()).switched !== null);
    expect((await env()).switched.agent).toMatchObject({ sessionId: a.id, outcome: 'busy' });
    expect(built.agents.get(a.id)).toMatchObject({ inPlace: true, terminal: true });

    expect((await answer('switch-back')).json()).toEqual({ switched: null });
    expect(git(host, 'branch', '--show-current').trim()).toBe(a.branch);
    await sleep(500);
    expect((await env()).switched).toBeNull();

    git(host, 'switch', '-q', 'main');
    await until(async () => (await env()).switched !== null);
    expect((await answer('park')).json().switched.agent.outcome).toBe('park-when-done');
    // Still mid-turn: it stays until the turn ends.
    expect(built.agents.get(a.id).inPlace).toBe(true);
    await a.hook('Stop');
    await until(() => built.agents.get(a.id).inPlace === false);
    expect(built.agents.get(a.id)).toMatchObject({ parked: true, terminal: false, activityNote: 'Left cube2: you switched it to main.' });
    expect((await env()).switched.agent.outcome).toBe('closed-and-released');
  });

  it('asks before restarting a running server: Leave it keeps it on the old code, Restart restarts it on the new branch', async () => {
    await call('POST', '/api/environments/cube2/server', { config: 'App' });
    await until(async () => (await env()).server !== null);
    expect((await env()).staleServer).toBeNull();

    git(host, 'switch', '-q', 'other');
    await until(async () => (await env()).switched !== null);
    const e = await env();
    expect(e.switched).toMatchObject({ from: 'main', to: 'other', server: { by: 'workbench', answer: null }, agent: null });
    expect(e.staleServer).toBe('main');
    expect(notices[0]!.body).toBe('Server: still running main’s code.');
    // The switch changed its files, but it isn't restarted by itself.
    await sleep(900);
    expect((await env()).runs).toHaveLength(1);
    expect((await env()).autoRestart).toBeNull();

    expect((await answer('leave')).json().switched.server.answer).toBe('leave');
    expect((await env()).staleServer).toBe('main');
    // Switching back clears the prompt and the mark.
    git(host, 'switch', '-q', 'main');
    await until(async () => (await env()).switched === null && (await env()).staleServer === null);

    git(host, 'switch', '-q', 'other');
    await until(async () => (await env()).switched !== null);
    expect((await answer('restart')).json().switched.server.answer).toBe('restart');
    await until(async () => (await env()).runs.length === 2);
    await until(async () => (await env()).server !== null);
    const after = await env();
    expect(after.autoRestart).toMatchObject({ why: 'you switched it to other', error: null });
    expect(after.staleServer).toBeNull();
    // Only answers it knows.
    expect((await answer('bogus')).statusCode).toBe(400);
  }, 20_000);
});
