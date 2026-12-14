import { describe, expect, it } from 'vitest';
import { cleanEnvironments, envProblem, environmentsFromRepo, parseEnvironmentsFile, queuePlaces, reposFrom, writeEnvironmentsFile, type Environment } from '../projectEnvs.ts';

const cube: Environment = { id: 'cube', type: 'unity', name: 'cube', path: '/code/cube', unityProject: 'CubeUnity', serverProject: 'Backend/Cube.sln', url: '', test: '', base: 'main', prefix: 'me/', queue: false };
const cube2: Environment = { ...cube, id: 'cube2', name: 'cube2', path: '/code/cube2' };
const trees: Environment = { id: 'cube2-worktrees', type: 'worktrees', name: 'Worktrees of cube2', from: 'cube2', folder: '', limit: 3, sparse: ['Backend', 'Tools'], presets: [{ name: 'Backend', dirs: ['Backend'] }], land: false, setup: '', queue: false };
const wb: Environment = { id: 'workbench', type: 'web', name: 'workbench', path: '/code/workbench', unityProject: '', serverProject: '', url: 'http://localhost:4646', test: 'npm test', base: 'main', prefix: '', queue: false };

describe('project environments', () => {
  it('writes environments.md and reads it back the same, notes and all', () => {
    const text = writeEnvironmentsFile([cube, cube2, trees, wb], 'Cube is the one Unity has open.');
    expect(text).toContain('  - id: cube\n    type: unity\n    path: /code/cube\n    unity: CubeUnity\n');
    expect(text).not.toContain('name: cube\n');
    expect(text).not.toContain('base: main');
    expect(parseEnvironmentsFile(text)).toEqual({ environments: [cube, cube2, trees, wb], queue: false, notes: 'Cube is the one Unity has open.' });
  });

  it('cleans what’s written by hand: bad entries go, ids are made unique, the limit is kept sensible', () => {
    const envs = cleanEnvironments([
      { type: 'unity', path: 'relative/path' },
      { type: 'bogus', path: '/x' },
      { type: 'web', path: '/code/app/', url: 'ftp://nope' },
      { type: 'web', name: 'App', path: '/code/app2' },
      { type: 'worktrees', from: 'app', limit: 900 },
      { type: 'worktrees' },
    ]);
    expect(envs.map((e) => e.id)).toEqual(['app', 'app-2', 'app-worktrees']);
    expect(envs[0]).toMatchObject({ path: '/code/app', url: '' });
    expect(envs[2]).toMatchObject({ limit: 20, sparse: [] });
    expect(parseEnvironmentsFile('---\nenvironments: [oops\n---\n').environments).toEqual([]);
  });

  it('keeps a checkout to one project, and worktrees to the project’s own checkouts', () => {
    const snap = { projectId: 's', projectTitle: 'Snap', environments: [cube, cube2, trees], notes: '', queue: false };
    expect(envProblem([cube, cube2, trees], [])).toBeNull();
    expect(envProblem([{ ...wb, path: '/code/cube/' }], [snap])).toBe('/code/cube/ is already Snap’s cube. A checkout belongs to one project.');
    expect(envProblem([{ ...wb, id: 'cube2' }], [snap])).toMatch(/Snap already has an environment called cube2/);
    expect(envProblem([cube, { ...cube2, path: '/code/cube' }], [])).toMatch(/are the same folder/);
    expect(envProblem([wb, trees], [])).toMatch(/isn’t one of this project’s checkouts/);
    expect(envProblem([cube2, trees, { ...trees, id: 'more' }], [])).toMatch(/has two worktree factories/);
  });

  it('makes Workbench’s checkouts from every project’s, each with its factory folded in', () => {
    const repos = reposFrom([
      { projectId: 's', projectTitle: 'Snap', environments: [cube, cube2, trees], notes: '', queue: false },
      { projectId: 'w', projectTitle: 'Workbench', environments: [wb], notes: '', queue: false },
    ]);
    expect(repos.map((r) => [r.id, r.projectId, r.kind, r.agentBranch, r.hostsWorktrees, r.worktreeLimit])).toEqual([
      ['cube', 's', 'unity', 'new', false, 0],
      ['cube2', 's', 'unity', 'new', true, 3],
      ['workbench', 'w', 'web', 'current', false, 0],
    ]);
    expect(repos[1]).toMatchObject({ sparse: true, defaultDirs: ['Backend', 'Tools'], factoryName: 'Worktrees of cube2', branchPrefix: 'me/', appUrl: '' });
    expect(repos[2]).toMatchObject({ appUrl: 'http://localhost:4646', test: 'npm test' });
  });

  it('turns checkouts from Settings into environments, once', () => {
    const old = { id: 'cube2', name: 'cube2', path: '/code/cube2', hostsWorktrees: true, worktreeRoot: '', base: 'main', branchPrefix: 'me/', sparse: true, defaultDirs: ['Backend'], presets: [], unityProject: 'CubeUnity', serverProject: '' };
    expect(environmentsFromRepo(old)).toEqual([
      { ...cube2, serverProject: '' },
      { id: 'cube2-worktrees', type: 'worktrees', name: 'Worktrees of cube2', from: 'cube2', folder: '', limit: 4, sparse: ['Backend'], presets: [], land: false, setup: '', queue: false },
    ]);
    expect(environmentsFromRepo({ ...old, id: 'cube', name: 'cube', path: '/code/cube', hostsWorktrees: false })).toHaveLength(1);
    // Workbench's own checkout: a web app at its own address, with no worktrees.
    const own = environmentsFromRepo({ id: 'workbench', name: 'workbench', path: '/code/workbench', hostsWorktrees: true, branchPrefix: '' }, { ownPath: '/code/workbench', ownUrl: 'http://localhost:4646' });
    expect(own).toEqual([{ ...wb, test: '' }]);
  });

  it('keeps a factory’s landing and setup, and folds them into its checkout', () => {
    const landing: Environment = { ...trees, id: 'wb-worktrees', name: 'Worktrees of workbench', from: 'workbench', sparse: [], presets: [], land: true, setup: 'npm ci' };
    const text = writeEnvironmentsFile([wb, landing]);
    expect(text).toContain('land: true');
    expect(text).toContain('setup: npm ci');
    const back = parseEnvironmentsFile(text).environments;
    expect(back[1]).toMatchObject({ land: true, setup: 'npm ci' });
    const [r] = reposFrom([{ projectId: 'p', projectTitle: 'P', environments: back, notes: '', queue: false }]);
    expect(r).toMatchObject({ id: 'workbench', hostsWorktrees: true, land: true, setup: 'npm ci' });
    expect(parseEnvironmentsFile(writeEnvironmentsFile([cube2, trees])).environments[1]).toMatchObject({ land: false, setup: '' });
  });

  it('keeps the project’s queue switch and each environment’s opt-in, and lists the queue’s places in the file’s order', () => {
    const text = writeEnvironmentsFile([{ ...wb, queue: true }, cube2, { ...trees, queue: true }], '', true);
    expect(text.startsWith('---\nqueue: true\nenvironments:')).toBe(true);
    const back = parseEnvironmentsFile(text);
    expect(back.queue).toBe(true);
    expect(back.environments.map((e) => e.queue)).toEqual([true, false, true]);
    expect(queuePlaces(back)).toEqual([
      { repoId: 'workbench', inPlace: true },
      { repoId: 'cube2', inPlace: false },
    ]);
    expect(reposFrom([{ projectId: 'p', projectTitle: 'P', ...back }]).map((r) => [r.id, r.queueInPlace, r.queueWorktrees])).toEqual([
      ['workbench', true, false],
      ['cube2', false, true],
    ]);
    // Both are off unless the file says so.
    expect(parseEnvironmentsFile(writeEnvironmentsFile([wb])).queue).toBe(false);
    expect(writeEnvironmentsFile([wb])).not.toContain('queue');
  });
});
