// Pull requests through the GitHub CLI (`gh`), which brings its own sign-in: Workbench keeps no GitHub
// token. Every call runs gh with an argument list, in the session's worktree so gh knows the repo.

import { normalizePr, type PullRequest } from '../../shared/agents.ts';
import { mentionsKey } from '../../shared/work.ts';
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

  private async gh(cwd: string, args: string[], input?: string): Promise<string> {
    const r = await this.runner(this.bin, args, { cwd, timeoutMs: 60_000, ...(input !== undefined ? { input } : {}) });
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

  /** The repo's pull requests, open or not, whose title or branch names a Jira ticket; newest first. */
  async forTicket(cwd: string, key: string, now: string): Promise<PullRequest[]> {
    const out = await this.gh(cwd, ['pr', 'list', '--state', 'all', '--search', key, '--json', `${FIELDS},headRefName`, '--limit', '20']);
    const rows = JSON.parse(out) as { title?: unknown; headRefName?: unknown }[];
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => mentionsKey(String(r.title ?? ''), key) || mentionsKey(String(r.headRefName ?? ''), key))
      .flatMap((r) => normalizePr(r, now) ?? [])
      .sort((a, b) => b.number - a.number);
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

  /** What a local review needs to know about a pull request. */
  async prDetails(cwd: string, url: string): Promise<{ number: number; title: string; url: string; headRef: string; headSha: string; base: string; files: string[] }> {
    const out = await this.gh(cwd, ['pr', 'view', url, '--json', 'number,title,url,headRefName,headRefOid,baseRefName,files']);
    const j = JSON.parse(out) as { number?: unknown; title?: unknown; url?: unknown; headRefName?: unknown; headRefOid?: unknown; baseRefName?: unknown; files?: { path?: unknown }[] };
    if (typeof j.number !== 'number' || typeof j.headRefOid !== 'string' || !/^[0-9a-f]{40}$/.test(j.headRefOid) || typeof j.baseRefName !== 'string') throw new GitHubError('gh didn’t describe the pull request.');
    return {
      number: j.number,
      title: typeof j.title === 'string' ? j.title : '',
      url: typeof j.url === 'string' ? j.url : url,
      headRef: typeof j.headRefName === 'string' ? j.headRefName : '',
      headSha: j.headRefOid,
      base: j.baseRefName,
      files: (j.files ?? []).flatMap((f) => (typeof f.path === 'string' ? [f.path] : [])),
    };
  }

  /** Sends one review (`repos/<repo>/pulls/<n>/reviews`), the payload on stdin; its page, if GitHub says. */
  async submitReview(cwd: string, repo: string, number: number, payload: object): Promise<string | null> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new GitHubError('That isn’t a GitHub repo name.', 400);
    const out = await this.gh(cwd, ['api', '--method', 'POST', `repos/${repo}/pulls/${number}/reviews`, '--input', '-'], JSON.stringify(payload));
    try {
      const j = JSON.parse(out) as { html_url?: unknown };
      return typeof j.html_url === 'string' ? j.html_url : null;
    } catch {
      return null;
    }
  }
}
