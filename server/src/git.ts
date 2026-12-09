// Git for Agents: list and inspect worktrees, make a (sparse) worktree on a new branch, remove one.
// Every call runs git with an argument list, never through a shell. Nothing here pushes, forces or
// deletes a branch that isn't merged unless the caller says so.

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Repo, WorktreeInfo } from '../../shared/agents.ts';
import { run, type Runner } from './exec.ts';

export class GitError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface RawWorktree {
  path: string;
  head: string;
  branch: string | null;
  main: boolean;
  prunable: boolean;
  locked: boolean;
}

const MIN = 60_000;

/** A path with symlinks resolved (macOS's /var is /private/var), for comparing with what git reports. */
export function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** `git worktree list --porcelain`. The first entry is the checkout itself. */
export function parseWorktreeList(text: string): RawWorktree[] {
  const out: RawWorktree[] = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean);
    const wt = lines.find((l) => l.startsWith('worktree '));
    if (!wt || lines.includes('bare')) continue;
    const branch = lines.find((l) => l.startsWith('branch '))?.slice(7) ?? null;
    out.push({
      path: wt.slice(9),
      head: lines.find((l) => l.startsWith('HEAD '))?.slice(5) ?? '',
      branch: branch ? branch.replace(/^refs\/heads\//, '') : null,
      main: out.length === 0,
      prunable: lines.some((l) => l === 'prunable' || l.startsWith('prunable ')),
      locked: lines.some((l) => l === 'locked' || l.startsWith('locked ')),
    });
  }
  return out;
}

/** Runs up to `limit` at once. */
async function pool<T, R>(items: readonly T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export class Git {
  private readonly runner: Runner;

  constructor(runner: Runner = run) {
    this.runner = runner;
  }

  /** git's output; a failure throws with git's own message. */
  async git(cwd: string, args: string[], timeoutMs = MIN): Promise<string> {
    const r = await this.runner('git', ['-C', cwd, ...args], { timeoutMs });
    if (r.code !== 0) throw new GitError((r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ') || `git ${args[0]} failed`);
    return r.stdout;
  }

  /** Like git(), but a failure is just false/null. */
  private async quiet(cwd: string, args: string[], timeoutMs = MIN): Promise<string | null> {
    const r = await this.runner('git', ['-C', cwd, ...args], { timeoutMs });
    return r.code === 0 ? r.stdout : null;
  }

  async isRepo(dir: string): Promise<boolean> {
    return (await this.quiet(dir, ['rev-parse', '--git-dir'])) !== null;
  }

  async worktrees(repoPath: string): Promise<RawWorktree[]> {
    return parseWorktreeList(await this.git(repoPath, ['worktree', 'list', '--porcelain']));
  }

  /** Every worktree of a repo, with changes, ahead/behind and merged. Slow on a big repo: a few git calls each. */
  async inspect(repo: Repo): Promise<WorktreeInfo[]> {
    const list = await this.worktrees(repo.path);
    const base = `origin/${repo.base}`;
    const tracks = await this.quiet(repo.path, ['for-each-ref', '--format=%(refname:short)\t%(upstream:track)', 'refs/heads']);
    const gone = new Set(
      (tracks ?? '')
        .split('\n')
        .filter((l) => l.endsWith('[gone]'))
        .map((l) => l.split('\t')[0]),
    );
    return pool(list, 4, async (w): Promise<WorktreeInfo> => {
      const info: WorktreeInfo = { repoId: repo.id, path: w.path, branch: w.branch, head: w.head, main: w.main, prunable: w.prunable, locked: w.locked, changes: null, ahead: null, behind: null, merged: null, sparse: false, sessionId: null };
      if (w.prunable || !existsSync(w.path)) return { ...info, prunable: true };
      const [status, counts, sparse] = await Promise.all([
        this.quiet(w.path, ['status', '--porcelain', '--untracked-files=no'], 2 * MIN),
        this.quiet(w.path, ['rev-list', '--left-right', '--count', `${base}...HEAD`]),
        this.quiet(w.path, ['config', '--get', 'core.sparseCheckout']),
      ]);
      if (status !== null) info.changes = status.split('\n').filter(Boolean).length;
      if (counts) {
        const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
        info.behind = behind ?? null;
        info.ahead = ahead ?? null;
      }
      info.sparse = sparse?.trim() === 'true';
      if (!w.main && w.branch) {
        if (w.branch && gone.has(w.branch)) info.merged = 'remote-gone';
        else if (info.ahead === 0) info.merged = 'in-base';
      }
      return info;
    });
  }

  /** `refs/heads/<b>` exists in the repo. */
  async hasBranch(repoPath: string, branch: string): Promise<boolean> {
    return (await this.quiet(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])) !== null;
  }

  /** The repo's hooks folder, relative, when it's a folder inside the repo (cube's is Tools/Git/GitHooks). */
  async hooksDir(repoPath: string): Promise<string | null> {
    const hooks = (await this.quiet(repoPath, ['config', '--get', 'core.hooksPath']))?.trim();
    if (!hooks) return null;
    const rel = path.relative(repoPath, path.resolve(repoPath, hooks));
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
  }

  /**
   * A new worktree at `dest` on a new branch from origin/<base>. With `dirs`, a sparse one: only those
   * folders (plus the repo's hooks folder) and the root's files are checked out, and Git LFS fetches only
   * what's in them. If any step fails, what this call made is taken away again.
   */
  async addWorktree(repo: Repo, branch: string, dest: string, dirs: string[], step: (s: string) => void): Promise<void> {
    if (existsSync(dest)) throw new GitError(`${dest} already exists.`);
    step(`Fetching origin/${repo.base}`);
    await this.git(repo.path, ['fetch', 'origin', repo.base], 10 * MIN);
    if (await this.hasBranch(repo.path, branch)) throw new GitError(`Branch ${branch} already exists.`);
    const base = `origin/${repo.base}`;
    let added = false;
    try {
      if (dirs.length === 0) {
        step('Checking out the worktree');
        added = true;
        await this.git(repo.path, ['worktree', 'add', '--no-track', '-b', branch, dest, base], 60 * MIN);
        return;
      }
      step('Creating the worktree');
      added = true;
      await this.git(repo.path, ['worktree', 'add', '--no-checkout', '--no-track', '-b', branch, dest, base], 5 * MIN);
      const hooks = await this.hooksDir(repo.path);
      const set = hooks && !dirs.some((d) => hooks === d || hooks.startsWith(`${d}/`)) ? [...dirs, hooks] : dirs;
      step(`Choosing folders: ${set.join(', ')}`);
      await this.git(dest, ['sparse-checkout', 'set', '--cone', ...set], 5 * MIN);
      step('Checking out files (Git LFS may take a while)');
      await this.git(dest, ['checkout'], 60 * MIN);
    } catch (err) {
      if (added) {
        await this.quiet(repo.path, ['worktree', 'remove', '--force', dest]);
        await this.quiet(repo.path, ['branch', '-D', branch]);
      }
      throw err;
    }
  }

  /**
   * Removes an added worktree, never the checkout itself, and never one with uncommitted changes. With
   * `deleteBranch`, the branch goes too, only if it's merged (in the base, or its remote branch is
   * gone); an unmerged one is kept, and named in the answer.
   */
  async removeWorktree(repo: Repo, dest: string, deleteBranch: boolean): Promise<{ keptBranch: string | null }> {
    const all = await this.inspect(repo);
    const w = all.find((x) => realPath(x.path) === realPath(dest));
    if (!w) throw new GitError('That isn’t a worktree of this repo.', 404);
    if (w.main) throw new GitError('That’s the checkout itself; Workbench never removes it.');
    if (w.locked) throw new GitError('That worktree is locked. Unlock it with git worktree unlock first.');
    if (w.prunable) {
      await this.git(repo.path, ['worktree', 'prune']);
    } else {
      if (w.changes === null) throw new GitError('Couldn’t read that worktree’s status, so it stays.');
      if (w.changes > 0) throw new GitError(`It has ${w.changes} uncommitted change${w.changes === 1 ? '' : 's'}. Commit or discard them first.`);
      await this.git(repo.path, ['worktree', 'remove', dest], 5 * MIN);
    }
    if (!deleteBranch || !w.branch) return { keptBranch: null };
    if (!w.merged) return { keptBranch: w.branch };
    await this.git(repo.path, ['branch', '-D', w.branch]);
    return { keptBranch: null };
  }

  async prune(repoPath: string): Promise<void> {
    await this.git(repoPath, ['worktree', 'prune']);
  }

  async fetch(repo: Repo): Promise<void> {
    await this.git(repo.path, ['fetch', '--prune', 'origin'], 10 * MIN);
  }
}
