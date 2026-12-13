import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PrReview } from '../../shared/prReview.ts';
import { buildApp, type App } from '../src/app.ts';
import { readFindings, reviewDirs } from '../src/prReview.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
const PR = 'https://github.com/o/cube/pull/5';
let dir: string;
let host: string;
let headSha: string;
let built: App;
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

/** An origin (at a path that reads as github.com/o/cube) with PR #5's head under refs/pull/5/head, and a clone. */
function makeRepos(): void {
  const origin = path.join(dir, 'github.com', 'o', 'cube.git');
  mkdirSync(path.join(origin, 'Backend'), { recursive: true });
  writeFileSync(path.join(origin, 'Backend', 'a.cs'), 'a\n');
  git(dir, 'init', '-q', '-b', 'main', origin);
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'first');
  git(dir, 'clone', '-q', origin, host);
  git(origin, 'checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(origin, 'Backend', 'a.cs'), 'a\nb\n');
  git(origin, 'commit', '-q', '-am', 'pr');
  headSha = git(origin, 'rev-parse', 'HEAD').trim();
  git(origin, 'update-ref', 'refs/pull/5/head', 'feature');
  git(origin, 'checkout', '-q', 'main');
  // Your checkout's own copy of the skill: Workbench runs this one, never the PR's.
  mkdirSync(path.join(host, '.claude', 'skills', 'sd-code-review'), { recursive: true });
  writeFileSync(path.join(host, '.claude', 'skills', 'sd-code-review', 'run-review.py'), '# stand-in\n');
}

async function until(f: (r: PrReview) => boolean, id: string): Promise<PrReview> {
  for (let i = 0; i < 200; i++) {
    const r = ((await call('GET', '/api/prreviews')).json() as PrReview[]).find((x) => x.id === id)!;
    if (f(r)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error('It never got there.');
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-prreview-'));
  host = path.join(dir, 'cube');
  makeRepos();
  // Stands in for gh: describes PR #5, and takes a review on stdin.
  const gh = path.join(dir, 'fake-gh');
  const view = JSON.stringify({ number: 5, title: 'Add b', url: PR, headRefName: 'feature', headRefOid: headSha, baseRefName: 'main', files: [{ path: 'Backend/a.cs' }] });
  writeFileSync(
    gh,
    ['#!/bin/sh', `d=${JSON.stringify(dir)}`, 'printf "%s\\n" "$*" >> "$d/gh-log"', 'case "$1 $2" in', `  "pr view") echo '${view}' ;;`, '  "api --method") cat > "$d/submitted"; echo \'{"html_url":"https://github.com/o/cube/pull/5#pullrequestreview-1"}\' ;;', 'esac', ''].join('\n'),
    { mode: 0o755 },
  );
  // Stands in for python3 running sd-code-review: logs its arguments, writes a finding and its verdict.
  const py = path.join(dir, 'fake-python');
  writeFileSync(
    py,
    [
      '#!/bin/sh',
      `d=${JSON.stringify(dir)}`,
      'printf "%s\\n" "$@" > "$d/py-args"',
      'mkdir -p .sd-code-review/backend/logic/validation',
      'echo "[review] Phase 1: scope" > .sd-code-review/review.log',
      'if [ -f "$d/hang" ]; then sleep 30; fi',
      `echo '{"findings":[{"claim_id":"C1","title":"Bad b","severity":"major","location":"Backend/a.cs:2","description":"d"},{"claim_id":"C2","title":"No","severity":"minor","location":"Backend/a.cs:1"}]}' > .sd-code-review/backend/logic.json`,
      `echo '{"claim_id":"C1","verdict":"valid","severity":"major","analysis":"Really bad."}' > .sd-code-review/backend/logic/validation/C1-valid-major.json`,
      `echo '{"claim_id":"C2","verdict":"invalid"}' > .sd-code-review/backend/logic/validation/C2-invalid-minor.json`,
      'echo "[review] Phase 9: done" >> .sd-code-review/review.log',
      'echo "[review] EXIT_CODE=0" >> .sd-code-review/review.log',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, ghBin: gh, pythonBin: py });
  const settings = (await call('GET', '/api/settings')).json();
  const repo = { id: 'cube', name: 'cube', path: host, hostsWorktrees: true, worktreeRoot: '', base: 'main', branchPrefix: 'cfish/', sparse: false, defaultDirs: [], presets: [], unityProject: '', serverProject: '', appUrl: '', agentBranch: 'new' as const };
  await call('PUT', '/api/settings', { ...settings, agents: { repos: [repo], permissionMode: 'auto' } });
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Local PR review', () => {
  it('makes a worktree at the head, turns upheld findings into drafts, and sends one review', async () => {
    expect((await call('POST', '/api/prreviews', { url: 'https://example.com/x' })).statusCode).toBe(400);
    const started = (await call('POST', '/api/prreviews', { url: PR })).json() as PrReview;
    expect(started).toMatchObject({ repo: 'o/cube', number: 5, branch: 'review/pr-5', headSha, status: 'preparing' });
    const ready = await until((r) => r.status !== 'preparing', started.id);
    expect(ready.status).toBe('ready');
    expect(readFileSync(path.join(ready.worktree, 'Backend', 'a.cs'), 'utf8')).toBe('a\nb\n');
    // Starting again finds the same review.
    expect((await call('POST', '/api/prreviews', { url: PR })).json().id).toBe(started.id);

    // Only Workbench's own flags reach the skill.
    expect((await call('POST', `/api/prreviews/${started.id}/run`, { flags: ['--force', '--post-comments'] })).statusCode).toBe(200);
    const done = await until((r) => r.run?.status !== 'running', started.id);
    expect(readFileSync(path.join(dir, 'py-args'), 'utf8').trim().split('\n')).toEqual([path.join(host, '.claude', 'skills', 'sd-code-review', 'run-review.py'), '--no-comments', '--branch', 'review/pr-5', '--base-branch', 'origin/main', '--force']);
    expect(done.run).toMatchObject({ status: 'done', exitCode: 0, findings: 1, phase: 'Phase 9: done', flags: ['--force'] });
    expect(done.drafts).toHaveLength(1);
    expect(done.drafts[0]).toMatchObject({ claimId: 'C1', path: 'Backend/a.cs', line: 2, inline: true, include: true });

    // You write one, edit it, and leave out nothing.
    const added = (await call('POST', `/api/prreviews/${started.id}/drafts`, { body: 'Nice work overall.' })).json() as PrReview;
    const mine = added.drafts.find((d) => d.claimId === null)!;
    expect((await call('PUT', `/api/prreviews/${started.id}/drafts/${mine.id}`, { body: 'Nice work.' })).json().drafts.find((d: { id: string }) => d.id === mine.id).body).toBe('Nice work.');

    expect((await call('POST', `/api/prreviews/${started.id}/submit`, { event: 'REQUEST_CHANGES', body: '' })).statusCode).toBe(400);
    const sent = (await call('POST', `/api/prreviews/${started.id}/submit`, { event: 'REQUEST_CHANGES', body: 'One fix.' })).json() as PrReview;
    expect(sent.submitted).toMatchObject({ event: 'REQUEST_CHANGES', url: 'https://github.com/o/cube/pull/5#pullrequestreview-1' });
    const payload = JSON.parse(readFileSync(path.join(dir, 'submitted'), 'utf8'));
    expect(payload).toMatchObject({ commit_id: headSha, event: 'REQUEST_CHANGES', body: 'One fix.\n\n---\n\nNice work.' });
    expect(payload.comments).toEqual([{ path: 'Backend/a.cs', line: 2, side: 'RIGHT', body: '**[C1] Major**: Bad b\n\nReally bad.' }]);
    expect(readFileSync(path.join(dir, 'gh-log'), 'utf8')).toContain('api --method POST repos/o/cube/pulls/5/reviews --input -');

    // Removing takes the worktree and its branch.
    expect((await call('POST', `/api/prreviews/${started.id}/remove`)).statusCode).toBe(200);
    expect(existsSync(ready.worktree)).toBe(false);
    expect(git(host, 'branch', '--list', 'review/pr-5').trim()).toBe('');
    expect((await call('GET', '/api/prreviews')).json()).toEqual([]);
  });

  it('stops a run and offers to carry on', async () => {
    writeFileSync(path.join(dir, 'hang'), '');
    const started = (await call('POST', '/api/prreviews', { url: PR })).json() as PrReview;
    await until((r) => r.status === 'ready', started.id);
    await call('POST', `/api/prreviews/${started.id}/run`, { flags: [] });
    expect((await call('POST', `/api/prreviews/${started.id}/run`, { flags: [] })).statusCode).toBe(409);
    for (let i = 0; i < 200 && !existsSync(path.join(dir, 'py-args')); i++) await new Promise((res) => setTimeout(res, 25));
    expect((await call('POST', `/api/prreviews/${started.id}/remove`)).statusCode).toBe(400);
    expect((await call('POST', `/api/prreviews/${started.id}/stop`)).statusCode).toBe(200);
    const stopped = await until((r) => r.run?.status !== 'running', started.id);
    expect(stopped.run).toMatchObject({ status: 'stopped', retry: { flag: '--resume' } });
    expect(stopped.drafts).toEqual([]);
  });
});

describe('review helpers', () => {
  it('checks out the PR’s top folders, without ones inside another', () => {
    expect(reviewDirs(['Backend/Svc/A/x.cs', 'Backend/y.cs', 'README.md', 'Client/Ui/z.cs'], ['Backend'])).toEqual(['Backend', 'Client/Ui']);
  });

  it('reads nothing from a folder that isn’t there', () => {
    expect(readFindings(path.join(os.tmpdir(), 'no-such-review-dir'))).toEqual({ claims: [], verdicts: [] });
  });
});
