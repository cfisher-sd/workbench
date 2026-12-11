// Git for Agents: list and inspect worktrees, make a (sparse) worktree on a new branch, remove one.
// Every call runs git with an argument list, never through a shell. Nothing here pushes, forces or
// deletes a branch that isn't merged unless the caller says so.

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { BranchChanges, Commit, FileChange, Repo, WorktreeInfo } from '../../shared/agents.ts';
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

/**
 * Files that differ from the merge base: `git diff --name-status` and `--numstat` (both with -z and
 * --no-renames) merged, plus untracked files from `git status --porcelain -z`.
 */
export function parseChanges(nameStatus: string, numstat: string, status: string): { files: FileChange[]; uncommitted: number } {
  const files = new Map<string, FileChange>();
  const ns = nameStatus.split('\0');
  for (let i = 0; i + 1 < ns.length; i += 2) {
    const code = ns[i]!.trim().charAt(0);
    const file = ns[i + 1]!;
    if (!file) continue;
    const st = code === 'A' || code === 'D' || code === 'T' ? code : 'M';
    files.set(file, { path: file, status: st, added: null, removed: null });
  }
  for (const rec of numstat.split('\0')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(rec.replace(/^\n/, ''));
    if (!m) continue;
    const f = files.get(m[3]!);
    if (f) {
      f.added = m[1] === '-' ? null : Number(m[1]);
      f.removed = m[2] === '-' ? null : Number(m[2]);
    }
  }
  let uncommitted = 0;
  for (const rec of status.split('\0')) {
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    const file = rec.slice(3);
    if (xy === '??') {
      if (!files.has(file)) files.set(file, { path: file, status: '?', added: null, removed: null });
    } else if (xy !== '!!') uncommitted++;
  }
  return { files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)), uncommitted };
}

/** `git log --format=%H%x1f%s%x1f%cI%x1e`. */
export function parseLog(text: string): Commit[] {
  return text
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', subject = '', at = ''] = r.split('\x1f');
      return { sha, subject, at };
    });
}

const MAX_DIFF = 400_000;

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

  /** How many files in a checkout differ from its HEAD, untracked ones included. */
  async uncommitted(dir: string): Promise<number> {
    return (await this.git(dir, ['status', '--porcelain'], 2 * MIN)).split('\n').filter(Boolean).length;
  }

  /** Where a checkout's origin remote points. */
  async origin(dir: string): Promise<string> {
    return (await this.git(dir, ['remote', 'get-url', 'origin'])).trim();
  }

  /** The repository a checkout belongs to: its common git folder, so a worktree and its host match. */
  private async commonDir(dir: string): Promise<string> {
    return realPath(path.resolve(dir, (await this.git(dir, ['rev-parse', '--git-common-dir'])).trim()));
  }

  /**
   * Puts `branch` (made in a worktree of the checkout at `source`) into the checkout at `target`, to try it
   * there. Changes to tracked files in `target` are stashed first (and put back if the switch fails).
   * If `target` is the same repository as `source`, the branch can't be checked out twice, so `target`
   * gets its commit with a detached HEAD. Otherwise the branch is fetched from `source` (fast-forward
   * only: a copy in `target` with commits of its own is left alone) and switched to.
   */
  async checkoutForTest(source: string, branch: string, target: string, step: (s: string) => void): Promise<{ previous: string; stashed: string | null; detached: boolean }> {
    const same = (await this.commonDir(source)) === (await this.commonDir(target));
    const current = (await this.git(target, ['branch', '--show-current'])).trim();
    const previous = current || (await this.git(target, ['rev-parse', '--short', 'HEAD'])).trim();
    if (!same) {
      step(`Fetching ${branch}`);
      try {
        await this.git(target, ['fetch', '--no-tags', source, current === branch ? branch : `${branch}:${branch}`], 10 * MIN);
      } catch (err) {
        if (err instanceof GitError && /non-fast-forward|rejected/.test(err.message)) {
          throw new GitError(`${branch} in ${target} has commits the worktree's doesn't. Push or drop them there first.`);
        }
        throw err;
      }
    }
    let stashed: string | null = null;
    if ((await this.git(target, ['status', '--porcelain', '--untracked-files=no'], 2 * MIN)).trim()) {
      stashed = `workbench: before testing ${branch}`;
      step('Stashing its changes');
      await this.git(target, ['stash', 'push', '-m', stashed], 5 * MIN);
    }
    step(`Checking out ${branch}`);
    try {
      if (same) await this.git(target, ['switch', '--detach', branch], 30 * MIN);
      else if (current === branch) await this.git(target, ['merge', '--ff-only', 'FETCH_HEAD'], 30 * MIN);
      else await this.git(target, ['switch', branch], 30 * MIN);
    } catch (err) {
      if (stashed) await this.quiet(target, ['stash', 'pop'], 5 * MIN);
      throw err;
    }
    return { previous, stashed, detached: same };
  }

  /**
   * Puts a checkout on a branch for an agent to work in it directly. `base`: a new branch from
   * origin/<base>; else an existing one, fetched first from `source` when that's another clone (the
   * worktree it was in). The checkout's tracked changes are stashed first, and put back if the switch fails.
   */
  async workIn(target: string, branch: string, o: { base?: string; source?: string }, step: (s: string) => void): Promise<{ previous: string; stashed: string | null }> {
    const current = (await this.git(target, ['branch', '--show-current'])).trim();
    const previous = current || (await this.git(target, ['rev-parse', '--short', 'HEAD'])).trim();
    if (o.base) {
      step(`Fetching origin/${o.base}`);
      await this.git(target, ['fetch', 'origin', o.base], 10 * MIN);
      if (await this.hasBranch(target, branch)) throw new GitError(`Branch ${branch} already exists in ${target}.`);
    } else if (o.source && (await this.commonDir(o.source)) !== (await this.commonDir(target))) {
      step(`Fetching ${branch}`);
      try {
        await this.git(target, ['fetch', '--no-tags', o.source, current === branch ? branch : `${branch}:${branch}`], 10 * MIN);
      } catch (err) {
        if (err instanceof GitError && /non-fast-forward|rejected/.test(err.message)) throw new GitError(`${branch} in ${target} has commits the worktree's doesn't. Push or drop them there first.`);
        throw err;
      }
    }
    let stashed: string | null = null;
    if ((await this.git(target, ['status', '--porcelain', '--untracked-files=no'], 2 * MIN)).trim()) {
      stashed = `workbench: before ${branch}`;
      step('Stashing its changes');
      await this.git(target, ['stash', 'push', '-m', stashed], 5 * MIN);
    }
    step(`Checking out ${branch}`);
    try {
      if (o.base) await this.git(target, ['switch', '--no-track', '-c', branch, `origin/${o.base}`], 30 * MIN);
      else if (current !== branch) await this.git(target, ['switch', branch], 30 * MIN);
      else if (o.source) await this.git(target, ['merge', '--ff-only', 'FETCH_HEAD'], 30 * MIN);
    } catch (err) {
      if (stashed) await this.quiet(target, ['stash', 'pop'], 5 * MIN);
      throw err;
    }
    return { previous, stashed };
  }

  /** Whether two checkouts are of one repository (a worktree and the checkout hosting it). */
  async sameRepo(a: string, b: string): Promise<boolean> {
    return (await this.commonDir(a)) === (await this.commonDir(b));
  }

  /** Files that differ in a worktree, untracked ones included (what would stop `git worktree remove`). */
  async dirty(dir: string): Promise<string[]> {
    return (await this.git(dir, ['status', '--porcelain'], 2 * MIN)).split('\n').filter(Boolean).map((l) => l.slice(3));
  }

  /** Takes a worktree away, keeping its branch. Refuses one with changes. */
  async dropWorktree(host: string, dest: string): Promise<void> {
    await this.git(host, ['worktree', 'remove', dest], 10 * MIN);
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
   * A worktree on `branch` at a pull request's head, for reviewing it: fetches the PR's head
   * (`pull/<n>/head`) and its base, then checks out only `dirs` (sparse) or everything. The branch is
   * made at the head commit, replacing an earlier review's branch of the same name.
   */
  async addReviewWorktree(repo: Repo, pr: { number: number; base: string; headSha: string }, branch: string, dest: string, dirs: string[], step: (s: string) => void): Promise<void> {
    if (existsSync(dest)) throw new GitError(`${dest} already exists.`);
    step(`Fetching the pull request and origin/${pr.base}`);
    await this.git(repo.path, ['fetch', 'origin', pr.base, `+refs/pull/${pr.number}/head:refs/remotes/origin/pr/${pr.number}`], 10 * MIN);
    let added = false;
    try {
      added = true;
      await this.git(repo.path, ['worktree', 'add', '--no-checkout', '--no-track', '-B', branch, dest, pr.headSha], 5 * MIN);
      if (dirs.length > 0) {
        const hooks = await this.hooksDir(repo.path);
        const set = hooks && !dirs.some((d) => hooks === d || hooks.startsWith(`${d}/`)) ? [...dirs, hooks] : dirs;
        step(`Choosing folders: ${set.join(', ')}`);
        await this.git(dest, ['sparse-checkout', 'set', '--cone', ...set], 5 * MIN);
      }
      step('Checking out files (Git LFS may take a while)');
      await this.git(dest, ['checkout'], 60 * MIN);
    } catch (err) {
      if (added) await this.removeReviewWorktree(repo, dest, branch);
      throw err;
    }
  }

  /** The PR's diff against its base, with GitHub's 3 lines of context: which lines take a comment. */
  async reviewDiff(dest: string, base: string, headSha: string): Promise<string> {
    return this.git(dest, ['diff', '--no-color', '--no-renames', `origin/${base}...${headSha}`], 5 * MIN);
  }

  /** A review worktree and its branch, whatever's in them: nothing there is yours to keep but the review. */
  async removeReviewWorktree(repo: Repo, dest: string, branch: string): Promise<void> {
    await this.quiet(repo.path, ['worktree', 'remove', '--force', dest]);
    await this.quiet(repo.path, ['worktree', 'prune']);
    await this.quiet(repo.path, ['branch', '-D', branch]);
  }

  /**
   * Removes an added worktree, never the checkout itself, and never one with uncommitted changes. With
   * `deleteBranch`, the branch goes too, only if it's merged (in the base, or its remote branch is
   * gone, or `prMerged`: its pull request was merged); an unmerged one is kept, and named in the answer.
   */
  async removeWorktree(repo: Repo, dest: string, deleteBranch: boolean, prMerged = false): Promise<{ keptBranch: string | null }> {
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
      const untracked = (await this.quiet(dest, ['status', '--porcelain', '--untracked-files=normal']))?.split('\n').filter((l) => l.startsWith('??')).length ?? 0;
      if (untracked > 0) throw new GitError(`It has ${untracked} untracked file${untracked === 1 ? '' : 's'} that would be lost. Commit or delete ${untracked === 1 ? 'it' : 'them'} first.`);
      await this.git(repo.path, ['worktree', 'remove', dest], 5 * MIN);
    }
    if (!deleteBranch || !w.branch) return { keptBranch: null };
    // A squash-merged pull request leaves the branch's commits out of the base: its PR says it's merged.
    if (!w.merged && !prMerged) return { keptBranch: w.branch };
    await this.git(repo.path, ['branch', '-D', w.branch]);
    return { keptBranch: null };
  }

  /** What `branch` in the worktree `dir` holds against origin/<base>, committed or not, and against its remote branch. */
  async changes(repo: Repo, dir: string, branch: string): Promise<Omit<BranchChanges, 'draft'>> {
    const base = `origin/${repo.base}`;
    const [head, counts, nameStatus, numstat, status, log, remote] = await Promise.all([
      this.quiet(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
      this.git(dir, ['rev-list', '--left-right', '--count', `${base}...${branch}`]),
      this.git(dir, ['diff', '--merge-base', base, '--no-renames', '--name-status', '-z'], 2 * MIN),
      this.git(dir, ['diff', '--merge-base', base, '--no-renames', '--numstat', '-z'], 2 * MIN),
      this.git(dir, ['status', '--porcelain', '-z', '--untracked-files=all'], 2 * MIN),
      this.git(dir, ['log', '--format=%H%x1f%s%x1f%cI%x1e', '-n', '200', `${base}..${branch}`]),
      this.quiet(dir, ['rev-list', '--left-right', '--count', `refs/remotes/origin/${branch}...${branch}`]),
    ]);
    const [behind = 0, ahead = 0] = counts.trim().split(/\s+/).map(Number);
    const r = remote?.trim().split(/\s+/).map(Number);
    return {
      base,
      head: head?.trim() || null,
      ahead,
      behind,
      ...parseChanges(nameStatus, numstat, status),
      commits: parseLog(log),
      remote: r && r.length === 2 ? { behind: r[0]!, ahead: r[1]! } : null,
    };
  }

  /** One file's diff against the merge base (working tree, so uncommitted edits show), cut at 400 KB. */
  async diff(repo: Repo, dir: string, file: string): Promise<{ text: string; cut: boolean }> {
    let text = await this.git(dir, ['diff', '--merge-base', `origin/${repo.base}`, '--no-renames', '--no-color', '--', file], 2 * MIN);
    if (!text) {
      // Untracked: show it as all new.
      const r = await this.runner('git', ['-C', dir, 'diff', '--no-index', '--no-color', '--', '/dev/null', file], { timeoutMs: MIN });
      text = r.code <= 1 ? r.stdout : '';
    }
    return text.length > MAX_DIFF ? { text: text.slice(0, MAX_DIFF), cut: true } : { text, cut: false };
  }

  /** Pushes the branch to origin and tracks it. Never forces: a branch that went its own way there is refused. */
  async push(dir: string, branch: string): Promise<void> {
    await this.git(dir, ['push', '--set-upstream', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], 10 * MIN);
  }

  async prune(repoPath: string): Promise<void> {
    await this.git(repoPath, ['worktree', 'prune']);
  }

  async fetch(repo: Repo): Promise<void> {
    await this.git(repo.path, ['fetch', '--prune', 'origin'], 10 * MIN);
  }
}
