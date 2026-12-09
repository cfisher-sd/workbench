import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { branchName, normalizeAgentSettings, slugify, worktreePath, type Repo } from '../../shared/agents.ts';
import { buildApp, type App } from '../src/app.ts';
import { parseWorktreeList } from '../src/git.ts';
import { MemorySecrets } from '../src/secrets.ts';
import { hookSettings, launcherScript, sq } from '../src/terminal.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let host: string;
let built: App;
let fakeClaude: string;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

/** An origin with Backend/, Client/ and Tools/Hooks/, and a full clone of it as the host checkout. */
function makeRepos(): void {
  const origin = path.join(dir, 'origin');
  mkdirSync(path.join(origin, 'Backend'), { recursive: true });
  mkdirSync(path.join(origin, 'Client'), { recursive: true });
  mkdirSync(path.join(origin, 'Tools', 'Hooks'), { recursive: true });
  writeFileSync(path.join(origin, 'README.md'), 'root\n');
  writeFileSync(path.join(origin, 'Backend', 'a.cs'), 'a\n');
  writeFileSync(path.join(origin, 'Client', 'b.cs'), 'b\n');
  writeFileSync(path.join(origin, 'Tools', 'Hooks', 'pre-commit'), '#!/bin/sh\n');
  git(dir, 'init', '-q', '-b', 'main', origin);
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'first');
  git(dir, 'clone', '-q', origin, host);
  git(host, 'config', 'core.hooksPath', 'Tools/Hooks');
  for (const k of ['user.name', 'user.email']) git(host, 'config', k, 't');
}

const repo = (extra: Partial<Repo> = {}) => ({ id: 'cube2', name: 'cube2', path: host, hostsWorktrees: true, worktreeRoot: '', base: 'main', branchPrefix: 'cfish/', sparse: true, defaultDirs: ['Backend'], presets: [], ...extra });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-agents-'));
  host = path.join(dir, 'cube2');
  makeRepos();
  // Stands in for claude: says how it was started, then echoes each line typed into it.
  fakeClaude = path.join(dir, 'fake-claude');
  writeFileSync(fakeClaude, '#!/bin/sh\necho "FAKE $*"\nwhile read line; do echo "got:$line"; done\n', { mode: 0o755 });
  built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, claudeBin: fakeClaude });
  const settings = (await call('GET', '/api/settings')).json();
  await call('PUT', '/api/settings', { ...settings, agents: { repos: [repo()], permissionMode: 'auto' } });
});

afterEach(async () => {
  await built.agents.settled();
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('naming', () => {
  it('slugs, branches and worktree folders', () => {
    expect(slugify('Fix the shop’s prices!')).toBe('fix-the-shops-prices');
    expect(slugify('a'.repeat(60))).toHaveLength(40);
    expect(branchName('cfish/', 'SNAP-123', 'Fix prices')).toBe('cfish/snap-123-fix-prices');
    expect(branchName('cfish/', null, 'Fix prices')).toBe('cfish/fix-prices');
    expect(branchName('cfish/', 'SNAP-1', 'snap-1 fix')).toBe('cfish/snap-1-fix');
    expect(worktreePath(repo({ path: '/x/cube2' }) as Repo, 'cfish/snap-1-fix')).toBe('/x/cube2-worktrees/snap-1-fix');
    expect(worktreePath(repo({ path: '/x/cube2', worktreeRoot: '/w' }) as Repo, 'other/a')).toBe('/w/other-a');
  });

  it('rejects bad repos and folders in settings', () => {
    const s = normalizeAgentSettings({ repos: [{ path: 'relative' }, { path: '/ok', defaultDirs: ['../up', '/abs', 'Backend/', 'Backend'] }], permissionMode: 'bogus' });
    expect(s.repos).toHaveLength(1);
    expect(s.repos[0]!.defaultDirs).toEqual(['Backend']);
    expect(s.permissionMode).toBe('default');
  });

  it('parses git worktree list', () => {
    const list = parseWorktreeList('worktree /a\nHEAD 1\nbranch refs/heads/main\n\nworktree /b\nHEAD 2\ndetached\nprunable gitdir file points to non-existent location\n\n');
    expect(list).toEqual([
      { path: '/a', head: '1', branch: 'main', main: true, prunable: false, locked: false },
      { path: '/b', head: '2', branch: null, main: false, prunable: true, locked: false },
    ]);
  });

  it('quotes the launcher safely, and resumes a conversation Claude Code already has', () => {
    expect(sq(`it's`)).toBe(`'it'\\''s'`);
    const s = { id: 'i', claudeId: 'c', title: `Bob's "fix" $(rm -rf)`, worktree: '/w t' };
    const script = launcherScript(s, { prompt: '/p/prompt.txt', settings: '/p/s.json' }, 'auto');
    expect(script).toContain(`--name 'Bob'\\''s "fix" $(rm -rf)'`);
    expect(script).toContain(`cd -- '/w t'`);
    expect(script).toContain(`-name 'c.jsonl'`);
    expect(script).toContain(`exec 'claude' --resume 'c' --settings '/p/s.json' --permission-mode 'auto'`);
    expect(launcherScript(s, { prompt: '/p', settings: '/s' }, 'default')).not.toContain('--permission-mode');
  });

  it('hooks post to Workbench with the token, and never block Claude', () => {
    const h = hookSettings(4646, 'sid', 'tok') as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> };
    expect(Object.keys(h.hooks)).toEqual(['UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd']);
    const cmd = h.hooks.Stop![0]!.hooks[0]!.command;
    expect(cmd).toContain(`'X-Workbench-Token: tok'`);
    expect(cmd).toContain(`'http://127.0.0.1:4646/api/agents/hooks/sid/Stop'`);
    expect(cmd.endsWith('|| true')).toBe(true);
    expect(h.hooks.PostToolUse![0]!.matcher).toBe('*');
  });
});

describe('sessions', () => {
  it('makes a sparse worktree for a task, links it, and starts Claude in it', async () => {
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Fix prices', notes: 'Shop is wrong' })).json();
    await call('POST', `/api/items/${task.id}/links`, { type: 'jira', key: 'SNAP-9' });
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', itemId: task.id })).json();
    expect(s).toMatchObject({ status: 'creating', branch: 'cfish/snap-9-fix-prices', ticket: 'SNAP-9', dirs: ['Backend'] });
    expect(s.worktree).toBe(path.join(dir, 'cube2-worktrees', 'snap-9-fix-prices'));
    expect(s.prompt).toContain('Shop is wrong');
    expect(s.prompt).toContain('- SNAP-9');
    expect(s.prompt).toContain('sparse checkout: only Backend');

    await built.agents.settled();
    const ready = (await call('GET', '/api/agents')).json()[0];
    expect(ready).toMatchObject({ status: 'ready', note: null });
    expect(existsSync(path.join(s.worktree, 'Backend', 'a.cs'))).toBe(true);
    expect(existsSync(path.join(s.worktree, 'README.md'))).toBe(true);
    expect(existsSync(path.join(s.worktree, 'Tools', 'Hooks', 'pre-commit'))).toBe(true);
    expect(existsSync(path.join(s.worktree, 'Client'))).toBe(false);
    expect(git(s.worktree, 'branch', '--show-current').trim()).toBe('cfish/snap-9-fix-prices');
    expect((await call('GET', '/api/items')).json()[0].links.map((l: { type: string }) => l.type)).toEqual(['jira', 'session']);
    expect(ready).toMatchObject({ terminal: true, activity: 'working' });
    const screen = await screenText(s.id, 'FAKE');
    expect(screen).toContain(`--session-id ${s.claudeId}`);
    expect(screen).toContain('--permission-mode auto');
  });

  it('fails cleanly when the branch already exists, and leaves nothing behind', async () => {
    git(host, 'branch', 'cfish/taken');
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Taken' })).json();
    await built.agents.settled();
    expect((await call('GET', '/api/agents')).json()[0]).toMatchObject({ id: s.id, status: 'failed', note: expect.stringContaining('already exists') });
    expect(existsSync(s.worktree)).toBe(false);
    expect((await call('GET', '/api/lights')).json().agents.red).toMatch(/Taken/);
  });

  it('lists worktrees and removes only safe ones', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Tidy' })).json();
    await built.agents.settled();
    const lists = (await call('GET', '/api/agents/worktrees')).json();
    const wts = lists[0].worktrees;
    expect(wts.map((w: { main: boolean; sessionId: string | null }) => [w.main, w.sessionId])).toEqual([
      [true, null],
      [false, s.id],
    ]);
    expect(wts[1]).toMatchObject({ changes: 0, ahead: 0, merged: 'in-base', sparse: true });

    expect((await call('POST', '/api/agents/worktrees/remove', { repoId: 'cube2', path: host })).statusCode).toBe(400);
    expect((await call('POST', '/api/agents/worktrees/remove', { repoId: 'cube2', path: s.worktree })).json().error).toMatch(/session works there/);

    await closeClaude(s.id);
    writeFileSync(path.join(s.worktree, 'Backend', 'a.cs'), 'changed\n');
    const refused = await call('POST', `/api/agents/sessions/${s.id}/remove`, { worktree: true, branch: true });
    expect(refused.json().error).toMatch(/1 uncommitted change/);
    git(s.worktree, 'checkout', '--', 'Backend/a.cs');
    expect((await call('POST', `/api/agents/sessions/${s.id}/remove`, { worktree: true, branch: true })).statusCode).toBe(200);
    expect(existsSync(s.worktree)).toBe(false);
    expect(git(host, 'branch', '--list', 'cfish/tidy').trim()).toBe('');
    expect((await call('GET', '/api/agents')).json()).toEqual([]);
  });

  it('keeps an unmerged branch when its worktree goes', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Work' })).json();
    await built.agents.settled();
    await closeClaude(s.id);
    writeFileSync(path.join(s.worktree, 'Backend', 'new.cs'), 'n\n');
    git(s.worktree, 'add', 'Backend/new.cs');
    git(s.worktree, 'commit', '-q', '-m', 'work');
    const r = await call('POST', `/api/agents/sessions/${s.id}/remove`, { worktree: true, branch: true });
    expect(r.json()).toEqual({ ok: true, note: 'Kept cfish/work: it has commits that aren’t merged.' });
    expect(git(host, 'branch', '--list', 'cfish/work').trim()).toContain('cfish/work');
    expect(existsSync(s.worktree)).toBe(false);
    expect((await call('GET', '/api/agents')).json()).toEqual([]);
    expect(existsSync(path.join(dir, 'data', 'sessions', s.id))).toBe(false);
  });

  it('checks a folder before it becomes a repo', async () => {
    expect((await call('POST', '/api/agents/check-repo', { path: host })).json()).toMatchObject({ ok: true });
    expect((await call('POST', '/api/agents/check-repo', { path: dir })).json()).toMatchObject({ ok: false });
    expect((await call('POST', '/api/agents/sessions', { repoId: 'nope', title: 'x' })).statusCode).toBe(400);
  });

  it('runs Claude in a terminal the page can attach to, type into, and close', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Term' })).json();
    await built.agents.settled();
    await screenText(s.id, 'FAKE');

    // A page on another site can't open the terminal.
    const evil = await built.app.inject({ method: 'GET', url: `/api/agents/sessions/${s.id}/term`, headers: { host: HOST, origin: 'http://evil.example', upgrade: 'websocket', connection: 'Upgrade' } });
    expect(evil.statusCode).toBe(403);

    const got: string[] = [];
    const ws = await built.app.injectWS(`/api/agents/sessions/${s.id}/term`, { headers: { origin: `http://${HOST}`, host: HOST } }, { onInit: (w) => void w.on('message', (m: Buffer) => got.push(m.toString())) });
    await until(() => got.some((m) => JSON.parse(m).t === 'snapshot'));
    expect(JSON.parse(got[0]!).d).toContain('FAKE');
    ws.send(JSON.stringify({ t: 'in', d: 'hello\r' }));
    await until(() => got.some((m) => m.includes('got:hello')));
    ws.terminate();

    expect((await call('POST', `/api/agents/sessions/${s.id}/remove`, { worktree: true })).json().error).toMatch(/still running/);
    await call('POST', `/api/agents/sessions/${s.id}/close`);
    await until(() => built.agents.get(s.id).terminal === false);
    expect(built.agents.get(s.id).activityNote).toMatch(/Claude exited/);

    // Resume starts it again.
    expect((await call('POST', `/api/agents/sessions/${s.id}/start`)).json()).toMatchObject({ terminal: true });
    await screenText(s.id, 'FAKE');
  });

  it('follows Claude through its hooks, and refuses a wrong token', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Hooks' })).json();
    await built.agents.settled();
    const settingsFile = JSON.parse(readFileSync(path.join(dir, 'data', 'sessions', s.id, 'claude-settings.json'), 'utf8'));
    const token = /X-Workbench-Token: ([0-9a-f]+)/.exec(JSON.stringify(settingsFile))![1]!;
    const hook = (event: string, body: object, t = token) =>
      built.app.inject({ method: 'POST', url: `/api/agents/hooks/${s.id}/${event}`, headers: { ...headers, 'x-workbench-token': t }, payload: body });

    expect((await hook('Stop', {}, 'f'.repeat(48))).statusCode).toBe(403);
    expect((await hook('Bogus', {})).statusCode).toBe(404);
    await hook('Notification', { message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' });
    expect(built.agents.get(s.id)).toMatchObject({ activity: 'needs-you', activityNote: 'Claude needs your permission to use Bash' });
    expect((await call('GET', '/api/lights')).json().agents.red).toMatch(/permission to use Bash/);
    await hook('PostToolUse', {});
    expect(built.agents.get(s.id).activity).toBe('working');
    await hook('Stop', {});
    expect(built.agents.get(s.id).activity).toBe('idle');
    const lights = (await call('GET', '/api/lights')).json();
    expect(lights.agents.red).toBeNull();
    expect(lights.agents.green).toMatch(/finished its turn/);
  });
});

async function closeClaude(id: string): Promise<void> {
  await call('POST', `/api/agents/sessions/${id}/close`);
  await until(() => built.agents.get(id).terminal === false);
}

async function until(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** The session's screen, once it shows `text`. */
async function screenText(id: string, text: string): Promise<string> {
  let snap = '';
  await until(() => {
    const a = built.agents.attach(id, () => {});
    snap = a?.snapshot ?? '';
    a?.detach();
    return snap.includes(text);
  });
  return snap;
}
