// Pull requests waiting on your review, from GitHub through `gh search prs --review-requested=@me`.
// Each can be talked through in a chat, with Claude reading the diff alongside you.

export interface ReviewRequest {
  url: string;
  number: number;
  title: string;
  /** owner/name, like seconddinner/cube. */
  repo: string;
  author: string;
  updatedAt: string;
  draft: boolean;
}

export interface ReviewState {
  items: ReviewRequest[];
  fetchedAt: string | null;
  refreshing: boolean;
  error: string | null;
}

export function emptyReviewState(): ReviewState {
  return { items: [], fetchedAt: null, refreshing: false, error: null };
}

const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

/** gh's JSON, newest first; anything that isn't a GitHub pull request is dropped. */
export function normalizeReviews(raw: unknown): ReviewRequest[] {
  if (!Array.isArray(raw)) return [];
  const out: ReviewRequest[] = [];
  for (const x of raw) {
    const r = (x ?? {}) as Record<string, unknown>;
    const repo = (r.repository ?? {}) as { nameWithOwner?: unknown };
    const author = (r.author ?? {}) as { login?: unknown };
    if (typeof r.url !== 'string' || !PR_URL.test(r.url) || typeof r.number !== 'number' || typeof repo.nameWithOwner !== 'string') continue;
    out.push({
      url: r.url,
      number: r.number,
      title: typeof r.title === 'string' ? r.title.slice(0, 300) : '',
      repo: repo.nameWithOwner,
      author: typeof author.login === 'string' ? author.login : '',
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
      draft: r.isDraft === true,
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** owner/name from a GitHub remote URL (https or ssh), else null. */
export function repoSlug(remote: string): string | null {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** What a review chat's Claude is told first. */
export function reviewPrompt(r: ReviewRequest, inRepo: boolean): string {
  return [
    `Help me review pull request #${r.number} in ${r.repo}: “${r.title}” by ${r.author || 'someone'} (${r.url}).`,
    '',
    `Read it with gh: \`gh pr view ${r.url} --comments\` for the description and discussion, and \`gh pr diff ${r.url}\` for the changes.${
      inRepo ? ' You’re in a checkout of the repo: read surrounding code for context, but don’t check out branches, change files, or run builds here.' : ''
    }`,
    'Then give me: what it does in a few lines; anything risky or wrong (bugs, edge cases, missing tests), most important first, with file and line; and smaller suggestions.',
    'Don’t approve, request changes or post comments on GitHub unless I ask. When I ask you to draft comments, write them for me to post.',
  ].join('\n');
}
