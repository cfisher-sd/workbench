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

// Moving an agent to a checkout of yours with a Unity project (a separate clone of the one hosting its
// worktree): its branch goes there, then Unity and the server's solution are opened on it.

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

describe('POST /api/agents/sessions/:id/move-in', () => {
  const PORT = 4998;
  const headers = { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` };
  let built: App;
  let opened: string[];
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const repo = (id: string, p: string, extra: Partial<Repo> = {}): Repo => ({ id, name: id, path: p, hostsWorktrees: false, worktreeRoot: '', base: 'main', branchPrefix: 'cfish/', sparse: false, defaultDirs: [], presets: [], unityProject: '', serverProject: '', appUrl: '', agentBranch: 'new' as const, ...extra });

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
    await call('PUT', '/api/settings', { ...settings, agents: { repos: [repo('cube2', host, { hostsWorktrees: true }), repo('cube', other, { unityProject: 'Unity', serverProject: 'Backend/App.sln', appUrl: '', agentBranch: 'new' as const })] } });
  });
  afterEach(async () => {
    await built.agents.settled();
    await built.app.close();
  });

  it('refuses while the worktree has uncommitted changes, then moves the agent and opens Unity', async () => {
    const made = await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Label', ticket: 'SNAP-2' });
    expect(made.statusCode).toBe(200);
    await built.agents.settled();
    const s = (await call('GET', '/api/agents')).json().find((x: { id: string }) => x.id === made.json().id);
    expect(s.status).not.toBe('failed');
    await call('POST', `/api/agents/sessions/${s.id}/close`);
    for (const end = Date.now() + 5000; built.agents.get(s.id).terminal && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
    writeFileSync(path.join(s.worktree, 'a.cs'), 'a\nwip\n');
    const refused = await call('POST', `/api/agents/sessions/${s.id}/move-in`, { repoId: 'cube' });
    expect(refused.statusCode).toBe(409);
    expect(opened).toEqual([]);
    expect(git(other, 'branch', '--show-current')).toBe('main');

    git(s.worktree, 'commit', '-q', '-am', 'wip');
    const done = await call('POST', `/api/agents/sessions/${s.id}/move-in`, { repoId: 'cube' });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ target: 'cube', previous: 'main', session: { inPlace: true, worktree: other, repoId: 'cube' }, unity: { version: '6000.0.84f1', already: false }, unityError: null, server: { file: 'Backend/App.sln', app: 'Rider', error: null } });
    expect(git(other, 'branch', '--show-current')).toBe(s.branch);
    expect(opened.sort()).toEqual([path.join(other, 'Backend/App.sln'), path.join(other, 'Unity')]);

    // Once there, it can't move in again.
    expect((await call('POST', `/api/agents/sessions/${s.id}/move-in`, { repoId: 'cube2' })).statusCode).toBe(400);
  });
});
