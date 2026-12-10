// Pull requests through the GitHub CLI (`gh`), which brings its own sign-in: Workbench keeps no GitHub
// token. Every call runs gh with an argument list, in the session's worktree so gh knows the repo.

import { normalizePr, type PullRequest } from '../../shared/agents.ts';
import { normalizeReviews, type ReviewRequest } from '../../shared/reviews.ts';
import { run, type Runner } from './exec.ts';

export class GitHubError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const FIELDS = 'number,url,title,state,isDraft';

export class GitHub {
  private readonly runner: Runner;
  private readonly bin: string;

  constructor(runner: Runner = run, bin = 'gh') {
    this.runner = runner;
    this.bin = bin;
  }

  private async gh(cwd: string, args: string[]): Promise<string> {
    const r = await this.runner(this.bin, args, { cwd, timeoutMs: 60_000 });
    if (r.code === 127) throw new GitHubError('The GitHub CLI (gh) isn’t installed. Install it with `brew install gh`, then `gh auth login`.', 400);
    if (r.code !== 0) throw new GitHubError((r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ') || `gh ${args[0]} failed`);
    return r.stdout;
  }

  /** The pull request whose head is `branch`, open or not; null when there's none. */
  async find(cwd: string, branch: string, now: string): Promise<PullRequest | null> {
    try {
      const out = await this.gh(cwd, ['pr', 'view', branch, '--json', FIELDS]);
      return normalizePr(JSON.parse(out), now);
    } catch (err) {
      if (err instanceof GitHubError && /no pull requests? found/i.test(err.message)) return null;
      throw err;
    }
  }

  /** Open pull requests waiting on your review, across GitHub. */
  async reviewRequests(): Promise<ReviewRequest[]> {
    const out = await this.gh(process.cwd(), ['search', 'prs', '--review-requested=@me', '--state=open', '--json', 'number,title,url,repository,author,updatedAt,isDraft', '--limit', '100']);
    return normalizeReviews(JSON.parse(out));
  }

  /** Opens a pull request from `head` into `base`, then reads it back. */
  async create(cwd: string, o: { base: string; head: string; title: string; body: string; draft: boolean }, now: string): Promise<PullRequest> {
    await this.gh(cwd, ['pr', 'create', '--base', o.base, '--head', o.head, '--title', o.title, '--body', o.body, ...(o.draft ? ['--draft'] : [])]);
    const pr = await this.find(cwd, o.head, now);
    if (!pr) throw new GitHubError('GitHub made the pull request but Workbench couldn’t read it back. Refresh in a moment.');
    return pr;
  }
}
