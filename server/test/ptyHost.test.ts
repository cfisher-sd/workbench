import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { HostTerminals } from '../src/ptyClient.ts';
import { MemorySecrets } from '../src/secrets.ts';

// The terminal host: sessions' terminals run in a process of their own, so they keep going while the
// Workbench server restarts, and the next server takes them back (screen, token and all).

let dir: string;
let sock: string;
const clients: HostTerminals[] = [];
const until = async (ok: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
};
const sh = (script: string) => ({ file: '/bin/sh', args: ['-c', script], cwd: dir, env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' } });
async function client(): Promise<HostTerminals> {
  const c = new HostTerminals(sock, path.join(dir, 'host.log'));
  await c.connect();
  clients.push(c);
  return c;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'wb-pty-'));
  sock = path.join(dir, 'pty.sock');
});
afterEach(async () => {
  // End whatever's still running and let the host go.
  const last = await client();
  await last.closeAll(2000);
  await last.stopHost();
  for (const c of clients.splice(0)) await c.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe('the terminal host', () => {
  it('keeps a terminal running while no server is connected, and hands it back with its screen', async () => {
    const a = await client();
    const exits: [string, number][] = [];
    a.onExit((id, code) => exits.push([id, code]));
    a.spawn('t1', sh('echo hello; while read l; do echo "got:$l"; done'), { token: 'tok-1' });
    let seen = '';
    const att = await a.attach('t1', (e) => e.type === 'data' && (seen += e.data));
    await until(async () => ((await a.attach('t1', () => {}))?.snapshot ?? '').includes('hello'));
    a.write('t1', 'one\r');
    await until(() => seen.includes('got:one'));
    att?.detach();

    // The server goes away; the terminal doesn't.
    await a.shutdown();
    const b = await client();
    expect(b.live()).toEqual([{ id: 't1', meta: { token: 'tok-1' } }]);
    expect(b.has('t1')).toBe(true);
    const back = await b.attach('t1', () => {});
    expect(back?.snapshot).toContain('hello');
    expect(back?.snapshot).toContain('got:one');
    b.write('t1', 'two\r');
    await until(async () => ((await b.attach('t1', () => {}))?.snapshot ?? '').includes('got:two'));

    const ended: [string, number][] = [];
    b.onExit((id, code) => ended.push([id, code]));
    b.hangup('t1');
    await until(() => ended.length > 0);
    expect(ended[0]![0]).toBe('t1');
    expect(b.has('t1')).toBe(false);
    expect(exits).toEqual([]);
  });

  it('tells the next server about a terminal that ended while none was connected', async () => {
    const a = await client();
    a.onExit(() => undefined);
    a.spawn('t2', sh('sleep 0.3; exit 3'), { token: 'tok-2' });
    await a.shutdown();
    await new Promise((r) => setTimeout(r, 800));
    const b = await client();
    expect(b.live()).toEqual([]);
    const ended: [string, number][] = [];
    b.onExit((id, code) => ended.push([id, code]));
    expect(ended).toEqual([['t2', 3]]);
  });
});

describe('Workbench restarting with an agent running', () => {
  const PORT = 4997;
  const HOST = `localhost:${PORT}`;
  const headers = { host: HOST, origin: `http://${HOST}` };
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env });
  let built: App;
  let host: string;
  let fakeClaude: string;
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const start = () =>
    buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, claudeBin: fakeClaude, ghBin: path.join(dir, 'fake-gh'), claudeProjects: path.join(dir, 'claude-projects'), ptyHost: { socket: sock, log: path.join(dir, 'host.log') } });

  beforeEach(async () => {
    const origin = path.join(dir, 'origin');
    mkdirSync(origin);
    writeFileSync(path.join(origin, 'a.txt'), 'a\n');
    git(dir, 'init', '-q', '-b', 'main', origin);
    git(origin, 'add', '.');
    git(origin, 'commit', '-q', '-m', 'first');
    host = path.join(dir, 'app');
    git(dir, 'clone', '-q', origin, host);
    fakeClaude = path.join(dir, 'fake-claude');
    writeFileSync(fakeClaude, '#!/bin/sh\necho "FAKE $*"\nwhile read line; do echo "got:$line"; done\n', { mode: 0o755 });
    // Stands in for gh: every pull request is merged.
    writeFileSync(path.join(dir, 'fake-gh'), `#!/bin/sh\necho '{"number":3,"url":"https://github.com/o/r/pull/3","title":"T","state":"MERGED","isDraft":false}'\n`, { mode: 0o755 });
    built = await start();
    const settings = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...settings, agents: { repos: [{ id: 'app', name: 'app', path: host, hostsWorktrees: true, worktreeRoot: '', base: 'main', branchPrefix: 't/', sparse: false, defaultDirs: [], presets: [], unityProject: '', serverProject: '', appUrl: '', agentBranch: 'new' as const }] } });
  });

  it('keeps the agent running, and the next Workbench takes it back', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'app', title: 'Survive' })).json();
    await built.agents.settled();
    expect((await call('POST', `/api/agents/sessions/${s.id}/start`)).json()).toMatchObject({ terminal: true });
    await until(async () => ((await built.agents.attach(s.id, () => {}))?.snapshot ?? '').includes('FAKE'));
    const token = /X-Workbench-Token: ([0-9a-f]+)/.exec(readFileSync(path.join(dir, 'data', 'sessions', s.id, 'claude-settings.json'), 'utf8'))![1]!;

    await built.app.close();
    expect(existsSync(sock)).toBe(true);
    built = await start();
    expect(built.agents.get(s.id).terminal).toBe(true);
    built.agents.type(s.id, 'still here\r');
    await until(async () => ((await built.agents.attach(s.id, () => {}))?.snapshot ?? '').includes('got:still here'));
    // Its hooks still get through with the token they were started with.
    const hook = await built.app.inject({ method: 'POST', url: `/api/agents/hooks/${s.id}/Stop`, headers: { ...headers, 'x-workbench-token': token }, payload: {} });
    expect(hook.statusCode).toBe(200);
    expect(built.agents.get(s.id).activity).toBe('idle');

    await call('POST', `/api/agents/sessions/${s.id}/close`);
    await until(() => built.agents.get(s.id).terminal === false);
    await built.agents.settled();
    await built.app.close();
  });

  it('leaves a done agent in its checkout after a restart while its Claude is still open', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'app', title: 'Stay', inPlace: 'app' })).json();
    await built.agents.settled();
    if (!built.agents.get(s.id).terminal) await call('POST', `/api/agents/sessions/${s.id}/start`);
    await call('POST', `/api/agents/sessions/${s.id}/pr/refresh`);
    expect(built.agents.get(s.id)).toMatchObject({ inPlace: true, pr: { state: 'MERGED' } });

    await built.app.close();
    built = await start();
    expect(built.agents.get(s.id)).toMatchObject({ inPlace: true, terminal: true });

    // Once Claude closes, it's freed.
    await call('POST', `/api/agents/sessions/${s.id}/close`);
    await until(() => built.agents.get(s.id).terminal === false);
    expect(built.agents.get(s.id)).toMatchObject({ inPlace: false, parked: true });
    await built.agents.settled();
    await built.app.close();
  });
});
