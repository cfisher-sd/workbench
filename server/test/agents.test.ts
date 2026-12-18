import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { branchName, normalizeAgentSettings, slugify, worktreePath, type Repo } from '../../shared/agents.ts';
import { buildApp, type App } from '../src/app.ts';
import { parseChanges, parseLog, parseWorktreeList } from '../src/git.ts';
import { MemorySecrets } from '../src/secrets.ts';
import { hookSettings, launcherScript, sq } from '../src/terminal.ts';
import { useRepos } from './envs.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let host: string;
let built: App;
let fakeClaude: string;
let fakeGh: string;
let builds = 0;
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

const repo = (extra: Partial<Repo> = {}) => ({ id: 'cube2', name: 'cube2', path: host, hostsWorktrees: true, worktreeRoot: '', base: 'main', branchPrefix: 'cfish/', sparse: true, defaultDirs: ['Backend'], presets: [], unityProject: '', serverProject: '', appUrl: '', agentBranch: 'new' as const, ...extra });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-agents-'));
  host = path.join(dir, 'cube2');
  makeRepos();
  // Stands in for claude: says how it was started, then echoes each line typed into it.
  fakeClaude = path.join(dir, 'fake-claude');
  // With an ignore-hup file there, it carries on through a hang-up, as Claude sometimes does.
  writeFileSync(fakeClaude, `#!/bin/sh\n[ -f '${path.join(dir, 'ignore-hup')}' ] && trap '' HUP\necho "FAKE $*"\nwhile read line; do echo "got:$line"; done\n`, { mode: 0o755 });
  // Stands in for gh: logs its arguments; `pr create` makes PR #7, `pr view` shows whatever gh-state holds.
  fakeGh = path.join(dir, 'fake-gh');
  writeFileSync(
    fakeGh,
    [
      '#!/bin/sh',
      `d=${JSON.stringify(dir)}`,
      'printf "%s\\n" "$*" >> "$d/gh-log"',
      'case "$1 $2" in',
      '  "pr view") if [ -f "$d/gh-state" ]; then cat "$d/gh-state"; else echo "no pull requests found for branch \\"$3\\"" >&2; exit 1; fi ;;',
      '  "pr list") if [ -f "$d/gh-list" ]; then cat "$d/gh-list"; else echo "[]"; fi ;;',
      '  "search prs") if [ -f "$d/gh-reviews" ]; then cat "$d/gh-reviews"; else echo "[]"; fi ;;',
      '  "pr create") echo \'{"number":7,"url":"https://github.com/o/r/pull/7","title":"T","state":"OPEN","isDraft":true}\' > "$d/gh-state"; echo https://github.com/o/r/pull/7 ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  builds = 0;
  // The test checkout stands in for Workbench's own, whose page landed work rebuilds.
  built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, claudeBin: fakeClaude, ghBin: fakeGh, claudeProjects: path.join(dir, 'claude-projects'), selfDir: host, buildWeb: async () => void builds++ });
  const settings = (await call('GET', '/api/settings')).json();
  await call('PUT', '/api/settings', { ...settings, agents: { ...settings.agents, permissionMode: 'auto' } });
  await useRepos(call, [repo()]);
});

afterEach(async () => {
  await built.agents.settled();
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('a ticket’s pull requests', () => {
  it('finds them on GitHub by the key in their title or branch, once per repo, open first', async () => {
    // A second checkout of the same repo isn't asked again.
    git(dir, 'clone', '-q', path.join(dir, 'origin'), path.join(dir, 'cube'));
    await useRepos(call, [repo(), repo({ id: 'cube', name: 'cube', path: path.join(dir, 'cube') })]);
    writeFileSync(
      path.join(dir, 'gh-list'),
      JSON.stringify([
        { number: 40, url: 'https://github.com/o/r/pull/40', title: 'SNAP-12: first go', state: 'MERGED', isDraft: false, headRefName: 'cfish/snap-12-fix' },
        { number: 41, url: 'https://github.com/o/r/pull/41', title: 'Follow-up', state: 'OPEN', isDraft: false, headRefName: 'cfish/snap-12-more' },
        { number: 42, url: 'https://github.com/o/r/pull/42', title: 'SNAP-123 is another ticket', state: 'OPEN', isDraft: false, headRefName: 'cfish/snap-123' },
      ]),
    );
    const res = await call('GET', '/api/jira/prs?key=SNAP-12');
    expect(res.statusCode).toBe(200);
    expect(res.json().error).toBeNull();
    expect(res.json().prs.map((p: { number: number }) => p.number)).toEqual([41, 40]);
    const log = () => readFileSync(path.join(dir, 'gh-log'), 'utf8').split('\n').filter((l) => l.startsWith('pr list'));
    expect(log()).toEqual(['pr list --state all --search SNAP-12 --json number,url,title,state,isDraft,headRefName --limit 20']);
    // Kept for a while, unless asked fresh.
    await call('GET', '/api/jira/prs?key=SNAP-12');
    expect(log()).toHaveLength(1);
    await call('GET', '/api/jira/prs?key=SNAP-12&fresh=1');
    expect(log()).toHaveLength(2);
    expect((await call('GET', '/api/jira/prs?key=nope')).statusCode).toBe(400);
  });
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
    // The connector's config takes several files: the prompt comes after --, or it reads as one.
    expect(launcherScript(s, { prompt: '/p', settings: '/s', mcp: '/m.json' }, 'default')).toContain(`--settings '/s' --mcp-config '/m.json' -- "$(cat '/p')"`);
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
  it('makes no more worktrees than its factory’s limit, and keeps a checkout its agents are in', async () => {
    const proj = await useRepos(call, [repo({ worktreeLimit: 1 })]);
    const first = await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'One' });
    expect(first.statusCode).toBe(200);
    const second = await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Two' });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toMatch(/Worktrees of cube2 already has 1 \(its limit\)/);
    await built.agents.settled();
    const gone = await call('PUT', `/api/projects/${proj}/environments`, { environments: [] });
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error).toMatch(/cube2 has agents \(One\)/);
  });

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
    // Its worktree is an environment of its own while it works there, never one Unity opens.
    const wt = (await call('GET', '/api/environments')).json().find((e: { id: string }) => e.id === `wt-${s.id}`);
    expect(wt).toMatchObject({ name: 'SNAP-9', path: s.worktree, worktree: { of: 'cube2', sessionId: s.id }, unity: null });
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === task.id).links.map((l: { type: string }) => l.type)).toEqual(['jira', 'session']);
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

  it('works directly in a checkout when asked: its changes stashed, one agent at a time, never removed', async () => {
    writeFileSync(path.join(host, 'README.md'), 'mine\n');
    // Taking the checkout restarts its server (once it's ready, and once).
    const restarts: string[] = [];
    built.environments.schedule = (envId, why, o) => void restarts.push(`${envId}: ${why}${o?.force ? ' (forced)' : ''}`);
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Tooltip', ticket: 'SNAP-5', inPlace: 'cube2' })).json();
    expect(s).toMatchObject({ worktree: host, inPlace: true, dirs: [], branch: 'cfish/snap-5-tooltip' });
    expect(s.prompt).toContain(`working directly in my cube2 checkout at ${host}`);
    await built.agents.settled();
    expect(built.agents.get(s.id)).toMatchObject({ status: 'ready', terminal: true });
    expect(restarts).toEqual(['cube2: SNAP-5’s agent took it (forced)']);
    expect(git(host, 'branch', '--show-current').trim()).toBe('cfish/snap-5-tooltip');
    expect(git(host, 'stash', 'list')).toContain('workbench: before cfish/snap-5-tooltip');
    expect(readFileSync(path.join(host, 'README.md'), 'utf8')).toBe('root\n');
    // Its standing rules say whose checkout it is.
    expect(readFileSync(path.join(dir, 'data', 'sessions', s.id, 'system.txt'), 'utf8')).toContain('Stay on cfish/snap-5-tooltip');

    const second = await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Other', inPlace: 'cube2' });
    expect(second.json().error).toMatch(/“Tooltip” already works in cube2/);

    await closeClaude(s.id);
    expect((await call('POST', `/api/agents/sessions/${s.id}/finish`)).statusCode).toBe(200);
    expect(existsSync(path.join(host, '.git'))).toBe(true);
    expect(git(host, 'branch', '--show-current').trim()).toBe('cfish/snap-5-tooltip');
  });

  it('parks an agent to free its checkout, then gives it a worktree when it’s resumed', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Caret', ticket: 'SNAP-7', inPlace: 'cube2' })).json();
    await built.agents.settled();
    const park = (closeClaude: boolean) => call('POST', `/api/agents/sessions/${s.id}/park`, { closeClaude });
    expect((await park(false)).json().error).toMatch(/Close Claude first/);
    writeFileSync(path.join(host, 'Backend', 'a.cs'), 'half done\n');
    expect((await park(true)).json().error).toMatch(/SNAP-7’s agent has 1 uncommitted change in cube2 \(Backend\/a.cs\)/);
    expect(built.agents.get(s.id).terminal).toBe(true);
    git(host, 'commit', '-q', '-am', 'caret');
    // Leftovers that aren't code or data (Unity's churn, say) don't stop it: they're the checkout's.
    writeFileSync(path.join(host, 'atlas.png'), 'x');

    // Parked: Claude closed, cube2 left as it is (on its branch), free for another agent.
    const parked = (await park(true)).json();
    expect(parked).toMatchObject({ inPlace: false, parked: true, terminal: false, dirs: ['Backend'] });
    expect(parked.worktree).toBe(path.join(`${host}-worktrees`, 'snap-7-caret'));
    expect(git(host, 'branch', '--show-current').trim()).toBe(s.branch);
    expect((await call('POST', `/api/agents/sessions/${s.id}/push`)).json().error).toMatch(/parked/);
    const next = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Next', ticket: 'SNAP-8', inPlace: 'cube2' })).json();
    await built.agents.settled();
    expect(git(host, 'branch', '--show-current').trim()).toBe(next.branch);
    await closeClaude(next.id);

    // Resumed: a worktree on its own branch, with its commit, then Claude.
    expect((await call('POST', `/api/agents/sessions/${s.id}/start`)).json()).toMatchObject({ status: 'creating', parked: true });
    await built.agents.settled();
    expect(built.agents.get(s.id)).toMatchObject({ status: 'ready', parked: false, inPlace: false, terminal: true });
    expect(git(parked.worktree, 'branch', '--show-current').trim()).toBe(s.branch);
    expect(git(parked.worktree, 'log', '-1', '--format=%s').trim()).toBe('caret');
  });

  it('parks an agent whose Claude doesn’t end on a hang-up, by telling it to quit', async () => {
    writeFileSync(path.join(dir, 'ignore-hup'), '');
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Stubborn', ticket: 'SNAP-11', inPlace: 'cube2' })).json();
    await built.agents.settled();
    expect(built.agents.get(s.id).terminal).toBe(true);
    // Past the launcher, into the stand-in's own HUP handling.
    await new Promise((r) => setTimeout(r, 500));
    const started = Date.now();
    const r = await call('POST', `/api/agents/sessions/${s.id}/park`, { closeClaude: true });
    // It outlasted the hang-up: told to quit after that.
    expect(Date.now() - started).toBeGreaterThan(2500);
    expect(r.json()).toMatchObject({ inPlace: false, parked: true, terminal: false });
  }, 15000);

  it('keeps a checkout from the next agent while one that left it still has Claude running there', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Left', ticket: 'SNAP-12', inPlace: 'cube2' })).json();
    await built.agents.settled();
    expect(built.agents.get(s.id).terminal).toBe(true);
    // However it came about: marked as gone from cube2 while its Claude still runs there.
    (built.agents as unknown as { release: (x: unknown) => void }).release(built.agents.get(s.id));
    const next = () => call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Next', ticket: 'SNAP-13', inPlace: 'cube2' });
    const refused = await next();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('SNAP-12’s Claude still runs in cube2, though it left. Close it first.');
    await closeClaude(s.id);
    // A chat open in the checkout (a project's chat runs where its code is) doesn't keep it.
    const chat = (await call('POST', '/api/agents/chats', { folder: host, question: 'Where does it stand?' })).json();
    await until(() => built.agents.get(chat.id).terminal === true);
    expect((await next()).statusCode).toBe(200);
    await built.agents.settled();
    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);
  });

  it('keeps a checkout’s own branch for an agent there when it says so, one at a time', async () => {
    await useRepos(call, [repo({ agentBranch: 'current', hostsWorktrees: false })]);
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Tidy the footer', inPlace: 'cube2' })).json();
    await built.agents.settled();
    expect(built.agents.get(s.id)).toMatchObject({ inPlace: true, branch: 'main', worktree: host });
    expect(git(host, 'branch', '--show-current').trim()).toBe('main');
    expect(git(host, 'stash', 'list').trim()).toBe('');
    expect(built.agents.get(s.id).prompt).toContain('on its branch main as it is');

    // Another can't start beside it; once it's parked, its turn there is over (no worktree to go to).
    expect((await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Next', inPlace: 'cube2' })).statusCode).toBe(409);
    const parked = (await call('POST', `/api/agents/sessions/${s.id}/park`, { closeClaude: true })).json();
    expect(parked).toMatchObject({ inPlace: false, parked: false, worktree: host });
    expect((await call('POST', `/api/agents/sessions/${s.id}/start`)).json().error).toMatch(/Its turn in cube2 is over/);
    // Free for the next, and the first comes back once that one's gone.
    const next = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Next', inPlace: 'cube2' })).json();
    await built.agents.settled();
    expect((await call('POST', `/api/agents/sessions/${s.id}/move-in`, { repoId: 'cube2' })).statusCode).toBe(409);
    await call('POST', `/api/agents/sessions/${next.id}/park`, { closeClaude: true });
    const back = await call('POST', `/api/agents/sessions/${s.id}/move-in`, { repoId: 'cube2' });
    expect(back.json()).toMatchObject({ session: { inPlace: true, worktree: host }, stashed: null });
  });

  it('works an own work item (no Jira) on the checkout’s branch, and frees it when you mark it done', async () => {
    const projId = await useRepos(call, [repo({ agentBranch: 'current', hostsWorktrees: false })], 'Workbench');
    const proj = { id: projId };
    await call('PUT', `/api/items/${proj.id}`, { setup: { tickets: 'none', inbox: false } });
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Footers', parentId: proj.id })).json();
    const work = (await call('POST', '/api/items', { kind: 'task', title: 'Make footers one height', parentId: thread.id })).json();
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', itemId: work.id, inPlace: 'cube2' })).json();
    await built.agents.settled();
    expect(built.agents.get(s.id)).toMatchObject({ ticket: null, branch: 'main', inPlace: true, title: 'Make footers one height' });
    expect(built.agents.get(s.id).prompt).not.toContain('Jira tickets:');

    // Done while Claude runs: it keeps the checkout until Claude closes, then its turn there is over.
    await call('PUT', `/api/items/${work.id}`, { status: 'done' });
    expect(built.agents.get(s.id).inPlace).toBe(true);
    await closeClaude(s.id);
    expect(built.agents.get(s.id)).toMatchObject({ inPlace: false, parked: false, activityNote: 'Left cube2: its work item is done.' });
    // It worked in the checkout itself, so leaving it holds no worktree: no environment of its own.
    expect((await call('GET', '/api/environments')).json().map((e: { id: string }) => e.id)).not.toContain(`wt-${s.id}`);
  });

  it('runs a work item unattended in a worktree that lands its own work, and finishes it: done, closed, worktree gone', async () => {
    const projId = await useRepos(call, [repo({ sparse: false, defaultDirs: [], land: true, setup: 'touch "$(git rev-parse --git-dir)/set-up"' })], 'Workbench');
    await call('PUT', `/api/items/${projId}`, { setup: { tickets: 'none', inbox: false } });
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Footers', parentId: projId })).json();
    const work = (await call('POST', '/api/items', { kind: 'task', title: 'Make footers one height', parentId: thread.id })).json();
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', itemId: work.id })).json();
    await built.agents.settled();
    expect(built.agents.get(s.id)).toMatchObject({ status: 'ready', inPlace: false });
    // The factory's setup ran in the new worktree before Claude started.
    expect(existsSync(path.join(git(s.worktree, 'rev-parse', '--absolute-git-dir').trim(), 'set-up'))).toBe(true);
    const prompt = built.agents.get(s.id).prompt;
    expect(prompt).toContain('runs unattended');
    expect(prompt).toContain('git push origin HEAD:main');
    expect(prompt).toContain('finish_work');
    expect(prompt).not.toContain('wait for me to say go');

    const token = JSON.parse(readFileSync(path.join(dir, 'data', 'sessions', s.id, 'mcp.json'), 'utf8')).mcpServers.workbench.env.WORKBENCH_TOKEN as string;
    const rpc = (method: string, params?: object) => built.app.inject({ method: 'POST', url: `/api/mcp/${s.id}`, headers: { ...headers, 'x-workbench-token': token }, payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } });
    const finish = async () => (await rpc('tools/call', { name: 'finish_work', arguments: {} })).json().result as { content: { text: string }[]; isError?: boolean };
    expect((await rpc('tools/list')).json().result.tools.map((t: { name: string }) => t.name)).toContain('finish_work');

    // Not landed: a commit only on its branch.
    writeFileSync(path.join(s.worktree, 'Backend', 'a.cs'), 'footer\n');
    mkdirSync(path.join(s.worktree, 'web'));
    writeFileSync(path.join(s.worktree, 'web', 'page.ts'), 'footer\n');
    git(s.worktree, 'add', '-A');
    git(s.worktree, 'commit', '-qm', 'footers');
    const early = await finish();
    expect(early.isError).toBe(true);
    expect(early.content[0]!.text).toMatch(/Not landed yet: 1 commit is on your branch but not on origin\/main/);
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === work.id).status).toBe('open');

    // Landed: pushed to origin's main. The work item is done, the checkout catches up, and the session goes.
    git(path.join(dir, 'origin'), 'config', 'receive.denyCurrentBranch', 'ignore');
    git(s.worktree, 'push', '-q', 'origin', 'HEAD:main');
    const done = await finish();
    expect(done.isError).toBeFalsy();
    expect(done.content[0]!.text).toContain('is marked done');
    expect(done.content[0]!.text).toContain('caught up');
    // It changed the page's code in Workbench's own checkout, so the page is rebuilt.
    expect(done.content[0]!.text).toContain('Its page is being rebuilt');
    expect(builds).toBe(1);
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === work.id).status).toBe('done');
    expect(readFileSync(path.join(host, 'Backend', 'a.cs'), 'utf8')).toBe('footer\n');
    await until(() => !built.agents.list().some((x) => x.id === s.id), 8000);
    expect(existsSync(s.worktree)).toBe(false);
    expect(git(host, 'branch', '--list', s.branch).trim()).toBe('');
  });

  it('frees a checkout by itself once its agent’s PR is merged or closed, and when another ticket asks', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Caret', ticket: 'SNAP-9', inPlace: 'cube2' })).json();
    await built.agents.settled();
    writeFileSync(path.join(dir, 'gh-state'), JSON.stringify({ number: 9, url: 'https://github.com/o/r/pull/9', title: 'T', state: 'MERGED', isDraft: false }));
    // Merged while Claude runs: it keeps cube2 until Claude closes.
    await call('POST', `/api/agents/sessions/${s.id}/pr/refresh`);
    expect(built.agents.get(s.id).inPlace).toBe(true);
    await closeClaude(s.id);
    expect(built.agents.get(s.id)).toMatchObject({ inPlace: false, parked: true, activityNote: 'Left cube2: PR #9 is merged.' });
    expect(git(host, 'branch', '--show-current').trim()).toBe(s.branch);

    // Asked from another ticket: a closed PR, seen now, frees it at once.
    const t = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Other', ticket: 'SNAP-10', inPlace: 'cube2' })).json();
    await built.agents.settled();
    await closeClaude(t.id);
    writeFileSync(path.join(dir, 'gh-state'), JSON.stringify({ number: 10, url: 'https://github.com/o/r/pull/10', title: 'T', state: 'CLOSED', isDraft: false }));
    const r = (await call('POST', `/api/agents/sessions/${t.id}/check-done`)).json();
    expect(r).toMatchObject({ done: 'PR #10 is closed', session: { inPlace: false, parked: true } });
  });

  it('moves an agent from its worktree into a checkout, conversation and all', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Caret', ticket: 'SNAP-6' })).json();
    await built.agents.settled();
    const move = () => call('POST', `/api/agents/sessions/${s.id}/move-in`, { repoId: 'cube2' });
    expect((await move()).json().error).toMatch(/Close Claude first/);
    await closeClaude(s.id);
    writeFileSync(path.join(s.worktree, 'Backend', 'a.cs'), 'fixed\n');
    expect((await move()).json().error).toMatch(/1 uncommitted change \(Backend\/a.cs\)/);
    git(s.worktree, 'commit', '-q', '-am', 'fix');
    const projects = path.join(dir, 'claude-projects');
    const oldDir = path.join(projects, s.worktree.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(path.join(oldDir, `${s.claudeId}.jsonl`), '{}\n');
    writeFileSync(path.join(host, 'README.md'), 'mine\n');

    const r = await move();
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ previous: 'main', stashed: 'workbench: before cfish/snap-6-caret', session: { worktree: host, inPlace: true, dirs: [] } });
    expect(existsSync(s.worktree)).toBe(false);
    expect(git(host, 'branch', '--show-current').trim()).toBe('cfish/snap-6-caret');
    expect(readFileSync(path.join(host, 'Backend', 'a.cs'), 'utf8')).toBe('fixed\n');
    expect(existsSync(path.join(projects, host.replace(/[^a-zA-Z0-9]/g, '-'), `${s.claudeId}.jsonl`))).toBe(true);
    // It's kept that way through a restart of Workbench.
    built.agents.load();
    expect(built.agents.get(s.id)).toMatchObject({ worktree: host, inPlace: true });
    const back = (await call('POST', `/api/agents/sessions/${s.id}/start`)).json();
    expect(back).toMatchObject({ worktree: host, terminal: true });
    await closeClaude(s.id);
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

  it('takes a file dropped on the terminal: the worktree’s own when it’s that file, else a copy', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Drops' })).json();
    await built.agents.settled();
    const send = (name: string, body: string, origin = `http://${HOST}`) =>
      built.app.inject({ method: 'POST', url: `/api/agents/sessions/${s.id}/drop?name=${encodeURIComponent(name)}`, headers: { host: HOST, origin, 'content-type': 'application/octet-stream' }, payload: Buffer.from(body) });
    const own = (await send('a.cs', 'a\n')).json();
    expect(own).toEqual({ path: path.join(built.agents.get(s.id).worktree, 'Backend', 'a.cs'), copied: false });
    const copy = (await send('shot.png', 'png')).json();
    expect(copy.copied).toBe(true);
    expect(readFileSync(copy.path, 'utf8')).toBe('png');
    expect((await send('x.png', 'png', 'http://evil.example')).statusCode).toBe(403);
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
  const end = Date.now() + 5000;
  for (;;) {
    const a = await built.agents.attach(id, () => {});
    const snap = a?.snapshot ?? '';
    a?.detach();
    if (snap.includes(text)) return snap;
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('finishing', () => {
  it('parses changes and logs', () => {
    const { files, uncommitted } = parseChanges('M\0a b.cs\0A\0new.cs\0D\0gone.cs\0', '1\t2\ta b.cs\0' + '3\t0\tnew.cs\0-\t-\tgone.cs\0', ' M a b.cs\0?? scratch.txt\0');
    expect(files).toEqual([
      { path: 'a b.cs', status: 'M', added: 1, removed: 2 },
      { path: 'gone.cs', status: 'D', added: null, removed: null },
      { path: 'new.cs', status: 'A', added: 3, removed: 0 },
      { path: 'scratch.txt', status: '?', added: null, removed: null },
    ]);
    expect(uncommitted).toBe(1);
    expect(parseLog('abc\x1fFix it\x1f2026-12-09T10:00:00Z\x1e\n')).toEqual([{ sha: 'abc', subject: 'Fix it', at: '2026-12-09T10:00:00Z' }]);
  });

  it('shows the branch, opens a pull request, and finishes once it is merged', async () => {
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Fix prices' })).json();
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', itemId: task.id, ticket: 'SNAP-4' })).json();
    await built.agents.settled();
    const wt = s.worktree as string;

    // Nothing yet: no pull request on GitHub, nothing committed.
    expect((await call('POST', `/api/agents/sessions/${s.id}/pr/refresh`)).json().pr).toBeNull();
    expect((await call('POST', `/api/agents/sessions/${s.id}/pr`, { title: 'x', body: '' })).statusCode).toBe(400);

    writeFileSync(path.join(wt, 'Backend', 'a.cs'), 'a2\n');
    git(wt, 'commit', '-q', '-am', 'Fix the prices');
    writeFileSync(path.join(wt, 'Backend', 'new.cs'), 'new\n');
    writeFileSync(path.join(wt, 'README.md'), 'edited\n');

    const c = (await call('GET', `/api/agents/sessions/${s.id}/changes`)).json();
    expect(c).toMatchObject({ base: 'origin/main', head: s.branch, ahead: 1, behind: 0, uncommitted: 1, remote: null });
    expect(c.files).toEqual([
      { path: 'Backend/a.cs', status: 'M', added: 1, removed: 1 },
      { path: 'Backend/new.cs', status: '?', added: null, removed: null },
      { path: 'README.md', status: 'M', added: 1, removed: 1 },
    ]);
    expect(c.commits.map((x: { subject: string }) => x.subject)).toEqual(['Fix the prices']);
    expect(c.draft.title).toBe('SNAP-4: Fix prices');
    expect(c.draft.body).toContain('- Fix the prices');

    expect((await call('GET', `/api/agents/sessions/${s.id}/diff?file=Backend/a.cs`)).json().text).toContain('+a2');
    expect((await call('GET', `/api/agents/sessions/${s.id}/diff?file=Backend/new.cs`)).json().text).toContain('+new');
    // Only files the branch changed: never another file, inside the worktree or out.
    expect((await call('GET', `/api/agents/sessions/${s.id}/diff?file=Client/b.cs`)).statusCode).toBe(404);
    expect((await call('GET', `/api/agents/sessions/${s.id}/diff?file=${encodeURIComponent('../../etc/passwd')}`)).statusCode).toBe(404);

    // Opening it pushes the branch, makes the PR with gh, and links it on the task.
    const opened = (await call('POST', `/api/agents/sessions/${s.id}/pr`, { title: 'SNAP-4: Fix prices', body: 'Body', draft: true })).json();
    expect(opened.pr).toMatchObject({ number: 7, state: 'OPEN', draft: true });
    expect(git(path.join(dir, 'origin'), 'branch', '--list', s.branch)).toContain(s.branch);
    const log = readFileSync(path.join(dir, 'gh-log'), 'utf8');
    expect(log).toContain(`pr create --base main --head ${s.branch} --title SNAP-4: Fix prices --body Body --draft`);
    expect(built.items.get(task.id).links).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'url', url: 'https://github.com/o/r/pull/7', label: 'PR #7' })]));
    expect((await call('POST', `/api/agents/sessions/${s.id}/pr`, { title: 'again', body: '' })).statusCode).toBe(409);
    expect((await call('GET', `/api/agents/sessions/${s.id}/changes`)).json().remote).toEqual({ ahead: 0, behind: 0 });

    // Squash-merged on GitHub: the branch's own commits never reach main, but the PR says merged.
    writeFileSync(path.join(dir, 'gh-state'), JSON.stringify({ number: 7, url: 'https://github.com/o/r/pull/7', title: 'T', state: 'MERGED', isDraft: false }));
    expect((await call('POST', `/api/agents/sessions/${s.id}/pr/refresh`)).json().pr.state).toBe('MERGED');
    expect(built.lights.signal('agents').green.some((g) => g.key === `merged:${s.id}`)).toBe(true);
    // The merge drafts the wrap-up: its ticket, and closing its task. Refreshing again doesn't make another.
    const [wrap] = (await call('GET', '/api/wrapups')).json();
    expect(wrap).toMatchObject({ trigger: 'merged', itemId: task.id, sessionId: s.id, pr: { number: 7 }, closeTask: { itemId: task.id } });
    expect(wrap.jira.map((j: { key: string; comment: string }) => [j.key, j.comment])).toEqual([['SNAP-4', 'Done in PR #7: T\nhttps://github.com/o/r/pull/7']]);
    await call('POST', `/api/agents/sessions/${s.id}/pr/refresh`);
    expect((await call('GET', '/api/wrapups')).json()).toHaveLength(1);

    // Finish refuses while a change isn't committed; Claude is closed by then either way.
    const blocked = await call('POST', `/api/agents/sessions/${s.id}/finish`);
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error).toContain('uncommitted');
    git(wt, 'checkout', '--', 'README.md');
    expect((await call('POST', `/api/agents/sessions/${s.id}/finish`)).json().error).toContain('1 untracked file that would be lost');
    rmSync(path.join(wt, 'Backend', 'new.cs'));
    const done = await call('POST', `/api/agents/sessions/${s.id}/finish`);
    expect(done.json()).toEqual({ ok: true, note: null });
    expect(existsSync(wt)).toBe(false);
    expect(git(host, 'branch', '--list', s.branch)).toBe('');
    expect((await call('GET', '/api/agents')).json()).toEqual([]);
    const links = built.items.get(task.id).links;
    expect(links.map((l) => l.type)).toEqual(['url']);
  });
});

describe('chats', () => {
  it('runs a thread’s chat where its project’s code is, with the thread’s folder added', async () => {
    const proj = { id: await useRepos(call, [repo()], 'Cube work') };
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Footers', parentId: proj.id })).json();
    const chat = (await call('POST', '/api/agents/chats', { itemId: thread.id, question: 'Where are we?' })).json();
    const notes = path.join(dir, 'data', 'projects', 'Cube-work', 'Footers');
    expect(chat).toMatchObject({ worktree: host, dirs: [notes] });
    expect(readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'open.sh'), 'utf8')).toContain(`--add-dir '${notes}'`);
    const rules = readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'system.txt'), 'utf8');
    expect(rules).toContain(`You’re running in my cube2 checkout, ${host}, where its code is`);
    expect(rules).toContain(`Its own folder is ${notes}, added to your working folders: its about.md`);
    expect(chat.prompt).toContain(`You’re in ${host}, where its code is, and its own folder is ${notes}.`);
    // A project without environments keeps its chats in their own folders.
    const other = (await call('POST', '/api/items', { kind: 'project', title: 'Notes only' })).json();
    const c2 = (await call('POST', '/api/agents/chats', { itemId: other.id })).json();
    expect(c2).toMatchObject({ worktree: path.join(dir, 'data', 'projects', 'Notes-only'), dirs: [] });
  });

  it('talks a project over as a whole, in its own folder', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'Kitchen' })).json();
    const chat = (await call('POST', `/api/items/${proj.id}/chat`)).json();
    expect(chat).toMatchObject({ kind: 'chat', itemId: proj.id, worktree: path.join(dir, 'data', 'projects', 'Kitchen') });
    const rules = readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'system.txt'), 'utf8');
    expect(rules).toContain('This is the project’s own chat, about the project as a whole');
    expect(rules).toContain(`make a new item inside “Kitchen” (parentId ${proj.id})`);
  });

  it('starts Claude in a folder with the item as context, and goes without touching anything', async () => {
    const settings = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...settings, agents: { ...settings.agents, chatPermissionMode: 'plan' } });
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Shop revamp', notes: 'Prices and bundles' })).json();
    await call('POST', '/api/items', { kind: 'task', title: 'Bundle API', parentId: init.id });
    await call('POST', `/api/items/${init.id}/links`, { type: 'url', url: 'https://claude.ai/artifact/abc', label: 'Design doc' });

    const chat = (await call('POST', '/api/agents/chats', { itemId: init.id, question: 'What’s left?' })).json();
    expect(chat).toMatchObject({ kind: 'chat', title: 'Chat: Shop revamp', status: 'ready', terminal: true, branch: '', repoId: '' });
    // About a project: its own folder in the projects folder.
    expect(chat.worktree).toBe(path.join(dir, 'data', 'projects', 'Shop-revamp'));
    // The rules for its folder come each time it starts, as an extra system prompt.
    const rules = readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'system.txt'), 'utf8');
    expect(rules).toContain('its about.md holds its details');
    expect(readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'open.sh'), 'utf8')).toContain('--append-system-prompt "$(cat');
    expect(chat.prompt).toContain('How to work in it is in your system prompt');
    expect(chat.prompt).toContain('my project “Shop revamp”');
    expect(chat.prompt).toContain('- Task: Bundle API (open)');
    expect(chat.prompt).toContain('Design doc: https://claude.ai/artifact/abc');
    expect(chat.prompt).toContain('artifacts tools');
    expect(chat.prompt.endsWith('What’s left?')).toBe(true);
    expect(built.items.get(init.id).links.some((l) => l.type === 'session' && l.sessionId === chat.id)).toBe(true);
    await screenText(chat.id, `--permission-mode plan`);

    // No branch: nothing to diff, push or finish, and it never marks a worktree.
    expect((await call('GET', `/api/agents/sessions/${chat.id}/changes`)).statusCode).toBe(400);
    expect((await call('POST', `/api/agents/sessions/${chat.id}/finish`)).statusCode).toBe(400);
    const wts = (await call('GET', '/api/agents/worktrees')).json();
    expect(wts[0].worktrees.every((w: { sessionId: string | null }) => w.sessionId === null)).toBe(true);

    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);
    expect((await call('POST', `/api/agents/sessions/${chat.id}/remove`, { worktree: true, branch: true })).json()).toEqual({ ok: true, note: null });
    expect(existsSync(dir)).toBe(true);
    expect(built.items.get(init.id).links.some((l) => l.type === 'session')).toBe(false);
  });

  it('records an artifact its chat publishes in the thread’s artifacts/, once per link', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Kitchen' })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Fruit', parentId: init.id })).json();
    const chat = (await call('POST', `/api/items/${thread.id}/chat`)).json();
    await built.agents.settled();
    const settingsFile = readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'claude-settings.json'), 'utf8');
    const token = /X-Workbench-Token: ([0-9a-f]+)/.exec(settingsFile)![1]!;
    const answer = (title: string) => [{ type: 'text', text: JSON.stringify({ slug: 's', title, url: 'https://claude.ai/artifact/Hum' }) }];
    const hook = (body: object) =>
      built.app.inject({ method: 'POST', url: `/api/agents/hooks/${chat.id}/PostToolUse`, headers: { ...headers, 'x-workbench-token': token }, payload: body });

    await hook({ tool_name: 'Bash', tool_response: answer('Not this') });
    expect(built.items.get(thread.id).artifacts).toEqual([]);
    await hook({ tool_name: 'mcp__claude-artifacts__publish_files', tool_input: {}, tool_response: answer('Simple fruits') });
    expect(built.items.get(thread.id).artifacts).toMatchObject([{ file: 'artifacts/Simple-fruits.md', title: 'Simple fruits', url: 'https://claude.ai/artifact/Hum', about: '' }]);
    // Republished under a new title: the same record, retitled.
    await hook({ tool_name: 'mcp__claude-artifacts__edit_version', tool_response: answer('Fruits') });
    expect(built.items.get(thread.id).artifacts.map((a: { file: string; title: string }) => [a.file, a.title])).toEqual([['artifacts/Simple-fruits.md', 'Fruits']]);
    await closeClaude(chat.id);
  });

  it('explores a thread, and plans an initiative, each in one chat of its own in its folder', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'P' })).json();
    const init = (await call('POST', '/api/items', { kind: 'thread', title: 'Shop', parentId: proj.id })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Bundles', parentId: init.id })).json();
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Loose end', parentId: thread.id })).json();
    expect((await call('POST', `/api/items/${task.id}/chat`)).statusCode).toBe(400);
    const chat = (await call('POST', `/api/items/${thread.id}/chat`)).json();
    expect(chat).toMatchObject({ kind: 'chat', itemId: thread.id, terminal: true, worktree: path.join(dir, 'data', 'projects', 'P', 'Shop', 'Bundles') });
    const rules = readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'system.txt'), 'utf8');
    expect(rules).toContain(`This chat belongs to my Workbench thread “Bundles” (id ${thread.id}), under “Shop”.`);
    expect(rules).toContain('body of about.md');
    expect(rules).toContain('This thread’s tasks are the file tasks.md in this folder');
    expect(rules).toContain('It has no tasks yet.');
    expect(rules).toContain('never put them on “Shop”');
    expect(rules).toContain('Separate work goes beside this thread');
    expect(rules).toContain('is recorded for you');
    expect(rules).toContain(`(parentId ${init.id})`);
    expect(built.items.get(thread.id).links.some((l) => l.type === 'session' && l.sessionId === chat.id)).toBe(true);
    // Again: the same chat, running.
    expect((await call('POST', `/api/items/${thread.id}/chat`)).json().id).toBe(chat.id);
    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);
    // Closed: explore resumes it.
    const back = (await call('POST', `/api/items/${thread.id}/chat`)).json();
    expect(back).toMatchObject({ id: chat.id, terminal: true });
    expect((await call('GET', '/api/agents')).json().filter((s: { kind: string }) => s.kind === 'chat')).toHaveLength(1);
    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);

    // An initiative plans in a chat of its own, in its folder, adding under itself.
    const plan = (await call('POST', `/api/items/${init.id}/chat`)).json();
    expect(plan).toMatchObject({ kind: 'chat', itemId: init.id, worktree: path.join(dir, 'data', 'projects', 'P', 'Shop') });
    expect(plan.id).not.toBe(chat.id);
    const planRules = readFileSync(path.join(dir, 'data', 'sessions', plan.id, 'system.txt'), 'utf8');
    expect(planRules).toContain('planning chat');
    expect(planRules).toContain(`(parentId ${init.id})`);
    await call('POST', `/api/agents/sessions/${plan.id}/close`);
    await until(() => built.agents.get(plan.id).terminal === false);
  });

  it('follows its item’s folder when it’s renamed, taking the conversation along', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Home cooking' })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Small kitchen', parentId: init.id })).json();
    const chat = (await call('POST', `/api/items/${thread.id}/chat`)).json();
    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);
    // What Claude Code saved, under the folder it ran in.
    const projects = path.join(dir, 'claude-projects');
    const oldDir = path.join(projects, chat.worktree.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(path.join(oldDir, chat.claudeId), { recursive: true });
    writeFileSync(path.join(oldDir, `${chat.claudeId}.jsonl`), '{}\n');

    await call('PUT', `/api/items/${init.id}`, { title: 'Cooking at home' });
    const home = path.join(dir, 'data', 'projects', 'Cooking-at-home', 'Small-kitchen');
    expect(existsSync(chat.worktree)).toBe(false);
    const back = (await call('POST', `/api/agents/sessions/${chat.id}/start`)).json();
    expect(back).toMatchObject({ id: chat.id, worktree: home, terminal: true });
    // Its standing rules name where it is now.
    expect(readFileSync(path.join(dir, 'data', 'sessions', chat.id, 'system.txt'), 'utf8')).toContain(`You’re in its own folder, ${home}:`);
    const newDir = path.join(projects, home.replace(/[^a-zA-Z0-9]/g, '-'));
    expect(existsSync(path.join(newDir, `${chat.claudeId}.jsonl`))).toBe(true);
    expect(existsSync(path.join(newDir, chat.claudeId))).toBe(true);
    expect(existsSync(path.join(oldDir, `${chat.claudeId}.jsonl`))).toBe(false);
    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);
  });

  it('refuses a folder that isn’t there', async () => {
    expect((await call('POST', '/api/agents/chats', { folder: path.join(dir, 'nope') })).json().error).toMatch(/no folder/);
    expect((await call('POST', '/api/agents/chats', { folder: 'relative' })).statusCode).toBe(400);
    const c = (await call('POST', '/api/agents/chats', { folder: host, question: 'How is the build set up?\nMore detail' })).json();
    expect(c).toMatchObject({ title: 'How is the build set up?', worktree: host });
    // Not about an item's folder: no standing rules.
    expect(existsSync(path.join(dir, 'data', 'sessions', c.id, 'system.txt'))).toBe(false);
    await call('POST', `/api/agents/sessions/${c.id}/close`);
    await until(() => built.agents.get(c.id).terminal === false);
  });
});

describe('assistant', () => {
  it('lists review requests, lights Assistant, and reviews one in a chat in its repo', async () => {
    git(host, 'remote', 'set-url', 'origin', 'https://github.com/o/cube.git');
    const url = 'https://github.com/o/cube/pull/3';
    writeFileSync(path.join(dir, 'gh-reviews'), JSON.stringify([{ url, number: 3, title: 'Add X', repository: { nameWithOwner: 'o/cube' }, author: { login: 'pat' }, updatedAt: '2026-12-09T10:00:00Z', isDraft: false }]));
    const state = (await call('POST', '/api/reviews/refresh')).json();
    expect(state.items).toHaveLength(1);
    expect(built.lights.signal('assistant').green.some((g) => g.key === `review:${url}`)).toBe(true);

    const chat = (await call('POST', '/api/reviews/chat', { url })).json();
    expect(chat).toMatchObject({ kind: 'chat', title: 'Review #3: Add X', worktree: host, pr: { number: 3, url, state: 'OPEN' } });
    expect(chat.prompt).toContain(`gh pr diff ${url}`);
    expect(chat.prompt).toContain('You’re in a checkout of the repo');
    // Asking again opens the same chat.
    expect((await call('POST', '/api/reviews/chat', { url })).json().id).toBe(chat.id);
    expect((await call('POST', '/api/reviews/chat', { url: 'https://github.com/o/cube/pull/999' })).statusCode).toBe(404);
    await call('POST', `/api/agents/sessions/${chat.id}/close`);
    await until(() => built.agents.get(chat.id).terminal === false);
  });

  it('starts today’s thread once, with the day in it', async () => {
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    await call('POST', '/api/items', { kind: 'task', title: 'Write the doc', due: day });
    const t = (await call('POST', '/api/assistant/today')).json();
    expect(t).toMatchObject({ kind: 'chat', day, worktree: dir });
    expect(t.title).toMatch(/^Today: /);
    expect(t.prompt).toContain('- Write the doc (due');
    expect(t.prompt).toContain('(calendar not connected)');
    expect((await call('POST', '/api/assistant/today')).json().id).toBe(t.id);
    await call('POST', `/api/agents/sessions/${t.id}/close`);
    await until(() => built.agents.get(t.id).terminal === false);
  });
});

describe('push and open a pull request from the ticket', () => {
  it('opens the PR, puts it in the ticket’s description and moves the ticket to review; again, it only pushes', async () => {
    // A Jira with SNAP-8 in progress: its description, and moves to review or done.
    const jira = { description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'AC' }] }] } as unknown, moves: [] as string[], status: 'In Progress' };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      if (u.pathname === '/rest/api/3/myself') return json({ accountId: 'me-1', displayName: 'Me' });
      if (u.pathname === '/rest/api/3/issue/SNAP-8/transitions') {
        if (init?.method === 'POST') {
          const id = JSON.parse(String(init.body)).transition.id as string;
          jira.moves.push(id);
          if (id === '41') jira.status = 'Ready For Review';
          return new Response(null, { status: 204 });
        }
        return json({
          transitions: [
            { id: '21', name: 'Block', to: { name: 'Blocked', statusCategory: { key: 'indeterminate' } } },
            { id: '41', name: 'Send to review', to: { name: 'Ready For Review', statusCategory: { key: 'indeterminate' } } },
            { id: '31', name: 'Done', to: { name: 'Done', statusCategory: { key: 'done' } } },
          ],
        });
      }
      if (u.pathname === '/rest/api/3/issue/SNAP-8' && init?.method === 'PUT') {
        jira.description = JSON.parse(String(init.body)).fields.description;
        return new Response(null, { status: 204 });
      }
      if (u.pathname === '/rest/api/3/issue/SNAP-8') {
        return json({ key: 'SNAP-8', fields: { summary: 'Caret', description: jira.description, status: { name: jira.status, statusCategory: { key: 'indeterminate' } }, issuetype: { name: 'Bug', hierarchyLevel: 0 }, updated: '2026-12-11T00:00:00.000+0000' } });
      }
      return json({ errorMessages: ['not faked'] }, 404);
    }) as typeof fetch;
    await built.app.close();
    built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data2'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, claudeBin: fakeClaude, ghBin: fakeGh, claudeProjects: path.join(dir, 'claude-projects'), fetchImpl });
    const settings = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...settings, agents: { ...settings.agents, permissionMode: 'auto' } });
    await useRepos(call, [repo()]);
    expect((await call('PUT', '/api/jira/credentials', { site: 'https://example.atlassian.net', email: 'me@example.com', token: 'a-token-long-enough' })).statusCode).toBe(200);

    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Caret', ticket: 'SNAP-8' })).json();
    await built.agents.settled();
    writeFileSync(path.join(s.worktree, 'Backend', 'a.cs'), 'a2\n');
    git(s.worktree, 'commit', '-q', '-am', 'Show the caret');

    const r = await call('POST', `/api/agents/sessions/${s.id}/ship`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ opened: true, session: { pr: { number: 7 } }, moved: { to: 'Ready For Review' } });
    // In the description, whether this put it there or the automatic add (on the PR appearing) did first.
    expect(['added', 'there']).toContain(r.json().description);
    expect(readFileSync(path.join(dir, 'gh-log'), 'utf8')).toContain(`pr create --base main --head ${s.branch} --title SNAP-8: Caret --body Jira: [SNAP-8](https://example.atlassian.net/browse/SNAP-8)`);
    expect(git(path.join(dir, 'origin'), 'branch', '--list', s.branch)).toContain(s.branch);
    expect(JSON.stringify(jira.description)).toContain('https://github.com/o/r/pull/7');
    expect(jira.moves).toEqual(['41']);

    // Pressed again with the PR open: it pushes new commits, and the ticket is left where it is.
    writeFileSync(path.join(s.worktree, 'Backend', 'a.cs'), 'a3\n');
    git(s.worktree, 'commit', '-q', '-am', 'More');
    const again = (await call('POST', `/api/agents/sessions/${s.id}/ship`, {})).json();
    expect(again).toMatchObject({ opened: false, description: 'there', moved: { stayed: 'Ready For Review' } });
    expect(jira.moves).toEqual(['41']);
    expect(git(path.join(dir, 'origin'), 'log', '-1', '--format=%s', s.branch).trim()).toBe('More');
    expect(readFileSync(path.join(dir, 'gh-log'), 'utf8').match(/pr create/g)).toHaveLength(1);
  });
});

describe('cleaning out old environments', () => {
  it('audits dead agents and worktrees, and cleans only the ticked ones that are still safe', async () => {
    const done = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Done' })).json();
    await built.agents.settled();
    const trees = `${host}-worktrees`;
    // As git names them (the temp folder is behind a symlink on a Mac).
    const real = (p: string) => path.join(realpathSync(path.dirname(p)), path.basename(p));
    // Made by hand in the factory's folder: one merged, one with work, one whose folder went.
    git(host, 'worktree', 'add', '-q', '-b', 'cfish/merged', path.join(trees, 'merged'), 'origin/main');
    git(host, 'worktree', 'add', '-q', '-b', 'cfish/unmerged', path.join(trees, 'unmerged'), 'origin/main');
    writeFileSync(path.join(trees, 'unmerged', 'README.md'), 'work\n');
    git(path.join(trees, 'unmerged'), 'commit', '-qam', 'work');
    git(host, 'worktree', 'add', '-q', '-b', 'cfish/gone', path.join(trees, 'gone'), 'origin/main');
    rmSync(path.join(trees, 'gone'), { recursive: true, force: true });
    // One of yours elsewhere is never listed.
    git(host, 'worktree', 'add', '-q', '-b', 'cfish/mine', path.join(dir, 'mine'), 'origin/main');

    const audit = (await call('GET', '/api/cleanup')).json();
    const by = (key: string) => audit.entries.find((e: { key: string }) => e.key === key);
    // Its branch has nothing beyond main, but Claude is working: left alone.
    expect(by(`session:${done.id}`)).toMatchObject({ action: 'finish', blocked: 'Claude is working', suggested: false });
    expect(by(`worktree:cube2:${real(path.join(trees, 'merged'))}`)).toMatchObject({ action: 'remove-worktree', suggested: true, blocked: null });
    expect(by(`worktree:cube2:${real(path.join(trees, 'unmerged'))}`)).toMatchObject({ suggested: false, why: 'no session works here; 1 commit not merged' });
    expect(by('prune:cube2')).toMatchObject({ action: 'prune', suggested: true });
    expect(audit.entries.some((e: { path: string | null }) => e.path === real(path.join(dir, 'mine')))).toBe(false);

    await closeClaude(done.id);
    const ticked = (await call('GET', '/api/cleanup')).json().entries.filter((e: { suggested: boolean }) => e.suggested).map((e: { key: string }) => e.key);
    expect(ticked).toContain(`session:${done.id}`);
    const res = (await call('POST', '/api/cleanup', { keys: [...ticked, 'session:nope'] })).json();
    expect(res.results.filter((r: { ok: boolean }) => r.ok)).toHaveLength(ticked.length);
    expect(res.results.find((r: { key: string }) => r.key === 'session:nope')).toMatchObject({ ok: false, note: 'It isn’t listed any more.' });
    expect((await call('GET', '/api/agents')).json()).toEqual([]);
    expect(existsSync(done.worktree)).toBe(false);
    expect(existsSync(path.join(trees, 'merged'))).toBe(false);
    expect(git(host, 'branch', '--list', 'cfish/merged', 'cfish/done').trim()).toBe('');
    // What wasn't ticked stays, and is still listed.
    expect(existsSync(path.join(trees, 'unmerged'))).toBe(true);
    expect(res.audit.entries.map((e: { key: string }) => e.key)).toEqual([`worktree:cube2:${real(path.join(trees, 'unmerged'))}`]);
    expect((await call('POST', '/api/cleanup', { keys: 'all' })).statusCode).toBe(400);
  });
});

describe('cleaning up one environment', () => {
  it('finishes a worktree’s agent, but not while Claude is working or its work is uncommitted', async () => {
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Tidy' })).json();
    await built.agents.settled();
    const env = `wt-${s.id}`;
    const check = async () => (await call('GET', `/api/environments/${env}/cleanup`)).json();
    expect((await check()).stops).toEqual(['“Tidy”’s Claude is working. Let it finish its turn, or stop it.']);
    expect((await call('POST', `/api/environments/${env}/cleanup`, { anyway: true })).statusCode).toBe(409);

    await closeClaude(s.id);
    writeFileSync(path.join(s.worktree, 'Backend', 'a.cs'), 'half done\n');
    expect((await check()).stops[0]).toMatch(/1 uncommitted change \(Backend\/a.cs\)/);
    git(s.worktree, 'commit', '-q', '-am', 'tidy');
    // Committed but never pushed nor merged: it asks first.
    const asks = (await check()).asks;
    expect(asks.join(' ')).toMatch(/1 commit not merged/);
    expect(asks.join(' ')).toMatch(/was never pushed/);
    const refused = await call('POST', `/api/environments/${env}/cleanup`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/^Clean it up anyway\?/);
    expect(existsSync(s.worktree)).toBe(true);

    const done = (await call('POST', `/api/environments/${env}/cleanup`, { anyway: true })).json();
    expect(done.notes).toEqual([`Kept ${s.branch}: it has commits that aren’t merged.`]);
    expect(existsSync(s.worktree)).toBe(false);
    expect((await call('GET', '/api/agents')).json()).toEqual([]);
    expect(git(host, 'branch', '--list', s.branch).trim()).toBe(s.branch);
  });

  it('frees a checkout: an agent not done is parked, its changes left alone; nothing there, nothing to do', async () => {
    expect((await call('GET', '/api/environments/cube2/cleanup')).json()).toEqual({ does: [], stops: [], asks: [] });
    expect((await call('POST', '/api/environments/cube2/cleanup', {})).statusCode).toBe(400);
    const s = (await call('POST', '/api/agents/sessions', { repoId: 'cube2', title: 'Caret', ticket: 'SNAP-7', inPlace: 'cube2' })).json();
    await built.agents.settled();
    await closeClaude(s.id);
    writeFileSync(path.join(host, 'Backend', 'a.cs'), 'half done\n');
    expect((await call('GET', '/api/environments/cube2/cleanup')).json().stops[0]).toMatch(/SNAP-7’s agent has 1 uncommitted change in cube2/);
    git(host, 'commit', '-q', '-am', 'caret');
    const c = (await call('GET', '/api/environments/cube2/cleanup')).json();
    expect(c.stops).toEqual([]);
    expect(c.does[0]).toMatch(/SNAP-7’s agent leaves cube2: it’s parked/);
    expect((await call('POST', '/api/environments/cube2/cleanup', { anyway: true })).statusCode).toBe(200);
    expect(built.agents.get(s.id)).toMatchObject({ parked: true, inPlace: false });
    expect(git(host, 'branch', '--show-current').trim()).toBe(s.branch);
  });
});
