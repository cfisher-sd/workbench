import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unityVersionOf, type Repo } from '../../shared/agents.ts';
import { buildApp, type App } from '../src/app.ts';
import { Git } from '../src/git.ts';
import { MemorySecrets } from '../src/secrets.ts';

// Test locally: a worktree's branch checked out in another checkout (a separate clone, or the worktree's
// own host), with that checkout's changes stashed, then Unity opened on it.

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env }).trim();
let dir: string;
let origin: string;
let host: string;
let other: string;
let tree: string;
const B = 'cfish/snap-1-label';

/** origin; host (a clone with a worktree on B, one commit ahead); other (a second clone, like cube beside cube2). */
function makeRepos(): void {
  origin = path.join(dir, 'origin');
  mkdirSync(path.join(origin, 'Unity', 'ProjectSettings'), { recursive: true });
  writeFileSync(path.join(origin, 'a.cs'), 'a\n');
  writeFileSync(path.join(origin, 'Unity', 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.84f1\nm_EditorVersionWithRevision: 6000.0.84f1 (abc)\n');
  git(dir, 'init', '-q', '-b', 'main', origin);
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'first');
  host = path.join(dir, 'cube2');
  other = path.join(dir, 'cube');
  for (const c of [host, other]) {
    git(dir, 'clone', '-q', origin, c);
    for (const k of ['user.name', 'user.email']) git(c, 'config', k, 't');
  }
  tree = path.join(dir, 'cube2-worktrees', 'snap-1-label');
  git(host, 'worktree', 'add', '-q', '-b', B, tree, 'origin/main');
  writeFileSync(path.join(tree, 'a.cs'), 'a\nlabel\n');
  git(tree, 'commit', '-q', '-am', 'Add the label');
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-test-locally-'));
  makeRepos();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('unityVersionOf', () => {
  it('reads the editor version', () => {
    expect(unityVersionOf('m_EditorVersion: 6000.0.84f1\nm_EditorVersionWithRevision: x')).toBe('6000.0.84f1');
    expect(unityVersionOf('nothing')).toBeNull();
  });
});

describe('checkoutForTest', () => {
  const g = new Git();
  const step = () => undefined;

  it('fetches the branch into another clone and switches to it', async () => {
    const r = await g.checkoutForTest(host, B, other, step);
    expect(r).toEqual({ previous: 'main', stashed: null, detached: false });
    expect(git(other, 'branch', '--show-current')).toBe(B);
    expect(readFileSync(path.join(other, 'a.cs'), 'utf8')).toBe('a\nlabel\n');
  });

  it('stashes the clone’s changes first, and fast-forwards when it’s already on the branch', async () => {
    writeFileSync(path.join(other, 'a.cs'), 'mine\n');
    const r = await g.checkoutForTest(host, B, other, step);
    expect(r.stashed).toBe(`workbench: before testing ${B}`);
    expect(git(other, 'stash', 'list')).toContain(`workbench: before testing ${B}`);
    // The agent commits more; pressing it again brings that along.
    writeFileSync(path.join(tree, 'b.cs'), 'b\n');
    git(tree, 'add', 'b.cs');
    git(tree, 'commit', '-q', '-m', 'More');
    const again = await g.checkoutForTest(host, B, other, step);
    expect(again).toEqual({ previous: B, stashed: null, detached: false });
    expect(readFileSync(path.join(other, 'b.cs'), 'utf8')).toBe('b\n');
  });

  it('won’t overwrite commits the clone made on the branch', async () => {
    await g.checkoutForTest(host, B, other, step);
    git(other, 'switch', '-q', 'main');
    git(other, 'switch', '-q', B);
    writeFileSync(path.join(other, 'c.cs'), 'c\n');
    git(other, 'add', 'c.cs');
    git(other, 'commit', '-q', '-m', 'Tweak while testing');
    git(other, 'switch', '-q', 'main');
    writeFileSync(path.join(tree, 'a.cs'), 'a\nlabel\nmore\n');
    git(tree, 'commit', '-q', '-am', 'Agent moves on');
    await expect(g.checkoutForTest(host, B, other, step)).rejects.toThrow(/has commits the worktree's doesn't/);
    expect(git(other, 'branch', '--show-current')).toBe('main');
  });

  it('uses a detached HEAD in the worktree’s own host, where the branch is already checked out', async () => {
    const r = await g.checkoutForTest(host, B, host, step);
    expect(r).toEqual({ previous: 'main', stashed: null, detached: true });
    expect(git(host, 'branch', '--show-current')).toBe('');
    expect(git(host, 'rev-parse', 'HEAD')).toBe(git(tree, 'rev-parse', 'HEAD'));
  });

  it('puts the stash back when the switch fails', async () => {
    writeFileSync(path.join(other, 'a.cs'), 'mine\n');
    // An untracked file the branch would overwrite makes the switch fail.
    writeFileSync(path.join(tree, 'new.cs'), 'theirs\n');
    git(tree, 'add', 'new.cs');
    git(tree, 'commit', '-q', '-m', 'New file');
    writeFileSync(path.join(other, 'new.cs'), 'in the way\n');
    await expect(g.checkoutForTest(host, B, other, step)).rejects.toThrow();
    expect(git(other, 'branch', '--show-current')).toBe('main');
    expect(readFileSync(path.join(other, 'a.cs'), 'utf8')).toBe('mine\n');
    expect(git(other, 'stash', 'list')).toBe('');
  });
});

describe('POST /api/agents/sessions/:id/test', () => {
  const PORT = 4998;
  const headers = { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` };
  let built: App;
  let opened: string[];
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const repo = (id: string, p: string, extra: Partial<Repo> = {}): Repo => ({ id, name: id, path: p, hostsWorktrees: false, worktreeRoot: '', base: 'main', branchPrefix: 'cfish/', sparse: false, defaultDirs: [], presets: [], unityProject: '', serverProject: '', ...extra });

  beforeEach(async () => {
    opened = [];
    built = await buildApp({
      port: PORT,
      dataDir: path.join(dir, 'data'),
      secrets: new MemorySecrets(),
      webDist: path.join(dir, 'none'),
      launchd: false,
      claudeBin: '/usr/bin/true',
      claudeProjects: path.join(dir, 'claude-projects'),
      openUnity: async (p) => (opened.push(p), { version: '6000.0.84f1', already: false }),
      openSolution: async (f) => (opened.push(f), 'Rider'),
    });
    const settings = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...settings, agents: { repos: [repo('cube2', host, { hostsWorktrees: true }), repo('cube', other, { unityProject: 'Unity', serverProject: 'Backend/App.sln' })] } });
  });
  afterEach(async () => {
    await built.agents.settled();
    await built.app.close();
  });

  it('asks first about uncommitted changes, then checks the branch out and opens Unity', async () => {
    const made = await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Label', ticket: 'SNAP-2' });
    expect(made.statusCode).toBe(200);
    await built.agents.settled();
    const s = (await call('GET', '/api/agents')).json().find((x: { id: string }) => x.id === made.json().id);
    expect(s.status).not.toBe('failed');
    writeFileSync(path.join(s.worktree, 'a.cs'), 'a\nwip\n');
    const asked = await call('POST', `/api/agents/sessions/${s.id}/test`, { repoId: 'cube' });
    expect(asked.json()).toEqual({ uncommitted: 1 });
    expect(opened).toEqual([]);
    expect(git(other, 'branch', '--show-current')).toBe('main');

    const done = await call('POST', `/api/agents/sessions/${s.id}/test`, { repoId: 'cube', force: true });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ branch: s.branch, target: 'cube', previous: 'main', detached: false, unity: { version: '6000.0.84f1', already: false }, unityError: null, server: { file: 'Backend/App.sln', app: 'Rider', error: null } });
    expect(git(other, 'branch', '--show-current')).toBe(s.branch);
    expect(opened.sort()).toEqual([path.join(other, 'Backend/App.sln'), path.join(other, 'Unity')]);

    // A checkout without a Unity project isn't a place to test.
    expect((await call('POST', `/api/agents/sessions/${s.id}/test`, { repoId: 'cube2' })).statusCode).toBe(400);
  });
});
