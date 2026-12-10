// Reviewing a pull request locally: a worktree at the PR's head, your checkout's sd-code-review run on
// it with --no-comments (so nothing reaches GitHub), its upheld findings turned into draft comments, and
// one GitHub review sent only from Submit review. The skill writes .sd-code-review/ in the worktree:
// <subsystem>/<specialization>.json holds the auditors' claims (title, severity, location), and
// <subsystem>/<specialization>/validation/<claim>-<verdict>-<severity>.json each validator's verdict.

export type RunStatus = 'running' | 'done' | 'failed' | 'stopped';

export interface ReviewRun {
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  /** The last "[review] Phase …" line. */
  phase: string | null;
  exitCode: number | null;
  flags: string[];
  /** Why it stopped short, in words. */
  message: string | null;
  /** A re-run that answers why it stopped: its flag and label. */
  retry: { flag: string; label: string } | null;
  findings: number | null;
}

export interface Draft {
  id: string;
  /** The finding it came from; null for one you wrote. */
  claimId: string | null;
  severity: string;
  path: string | null;
  line: number | null;
  /** Whether GitHub takes it on that line: the line is in the PR's diff. */
  inline: boolean;
  body: string;
  include: boolean;
  /** Edited by you: a new run leaves it alone. */
  edited: boolean;
}

export interface PrReview {
  id: string;
  url: string;
  /** owner/name */
  repo: string;
  number: number;
  title: string;
  repoId: string;
  base: string;
  headRef: string;
  headSha: string;
  /** The local branch at the PR's head the worktree is on. */
  branch: string;
  worktree: string;
  status: 'preparing' | 'ready' | 'failed';
  note: string | null;
  createdAt: string;
  run: ReviewRun | null;
  drafts: Draft[];
  submitted: { at: string; event: ReviewEvent; url: string | null } | null;
}

export type ReviewEvent = 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE';

/** "o/r#12": the review's local branch. */
export function reviewBranch(number: number): string {
  return `review/pr-${number}`;
}

/** Lines on the PR's side that GitHub takes a comment on: inside a hunk of `git diff` (3 lines of context). */
export function commentableLines(diff: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  let file: string | null = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      if (file && !out.has(file)) out.set(file, new Set());
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h && file) {
      const start = Number(h[1]);
      const count = h[2] === undefined ? 1 : Number(h[2]);
      const set = out.get(file)!;
      for (let n = start; n < start + count; n++) set.add(n);
    }
  }
  return out;
}

/** "path/File.cs:142", "path/File.cs:142-150", "path/File.cs:142 (Method)" or a bare path. */
export function parseLocation(location: string): { path: string | null; line: number | null } {
  const t = location.trim().replace(/^`|`$/g, '');
  if (!t) return { path: null, line: null };
  const m = /^(.+?):(\d+)(?:-\d+)?(?:\s*\(.*\))?\s*$/.exec(t);
  if (m) return { path: m[1]!, line: Number(m[2]) };
  return { path: t.split(/\s/)[0] ?? null, line: null };
}

export interface Claim {
  claim_id: string;
  title?: string;
  severity?: string;
  location?: string;
  description?: string;
  suggestion?: string;
}

export interface Verdict {
  claim_id: string;
  verdict: string;
  severity?: string;
  title?: string;
  analysis?: string;
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, major: 1, moderate: 2, minor: 3, nit: 4 };

/**
 * Upheld findings as drafts, most severe first: on their line when GitHub takes it, else general with
 * their location first. Only `valid` verdicts count.
 */
export function draftsFrom(claims: readonly Claim[], verdicts: readonly Verdict[], commentable: Map<string, Set<number>>, id: (n: number) => string): Draft[] {
  const byId = new Map(claims.map((c) => [c.claim_id, c]));
  const valid = verdicts.filter((v) => v.verdict === 'valid');
  const seen = new Set<string>();
  const out: Draft[] = [];
  for (const v of valid) {
    if (seen.has(v.claim_id)) continue;
    seen.add(v.claim_id);
    const c = byId.get(v.claim_id);
    const severity = (v.severity ?? c?.severity ?? 'unknown').toLowerCase();
    const { path, line } = parseLocation(c?.location ?? '');
    const inline = path !== null && line !== null && (commentable.get(path)?.has(line) ?? false);
    const title = v.title ?? c?.title ?? '';
    const analysis = (v.analysis ?? c?.description ?? '').trim();
    const head = `**[${v.claim_id}] ${severity.charAt(0).toUpperCase()}${severity.slice(1)}**: ${title}`;
    const where = !inline && c?.location ? `**Location:** \`${c.location}\`\n\n` : '';
    out.push({ id: id(out.length), claimId: v.claim_id, severity, path, line, inline, body: `${where}${head}${analysis ? `\n\n${analysis}` : ''}`, include: true, edited: false });
  }
  return out.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || (a.path ?? '').localeCompare(b.path ?? '') || (a.line ?? 0) - (b.line ?? 0));
}

/** A new run's drafts: the ones you edited or wrote stay, the earlier run's untouched ones are replaced. */
export function mergeDrafts(old: readonly Draft[], fresh: readonly Draft[]): Draft[] {
  const kept = old.filter((d) => d.edited || d.claimId === null);
  const keptClaims = new Set(kept.flatMap((d) => (d.claimId ? [d.claimId] : [])));
  return [...kept, ...fresh.filter((d) => !d.claimId || !keptClaims.has(d.claimId))];
}

/** What an exit code means, and the re-run that answers it. */
export function exitOutcome(code: number | null): { status: RunStatus; message: string | null; retry: ReviewRun['retry'] } {
  switch (code) {
    case 0:
      return { status: 'done', message: null, retry: null };
    case 2:
      return { status: 'failed', message: 'The branch is stale against its base.', retry: { flag: '--force', label: 'Run anyway (--force)' } };
    case 3:
      return { status: 'failed', message: 'It found nothing in scope to review.', retry: { flag: '--audit-all-files', label: 'Review every file (--audit-all-files)' } };
    case 4:
      return { status: 'failed', message: 'It stopped for a decision (usually too many claims).', retry: { flag: '--resume', label: 'Carry on (--resume)' } };
    case null:
      return { status: 'stopped', message: 'It was stopped.', retry: { flag: '--resume', label: 'Carry on (--resume)' } };
    default:
      return { status: 'failed', message: `It failed (exit ${code}). See .sd-code-review/review.log in the worktree.`, retry: { flag: '', label: 'Run again' } };
  }
}

/** The last "[review] Phase …" line, and the exit code once it's written. */
export function readLog(log: string): { phase: string | null; exitCode: number | null } {
  let phase: string | null = null;
  let exitCode: number | null = null;
  for (const line of log.split('\n')) {
    const p = /\[review\]\s+(Phase .*)$/.exec(line);
    if (p) phase = p[1]!.trim().slice(0, 200);
    const e = /\[review\]\s+EXIT_CODE=(\d+)/.exec(line);
    if (e) exitCode = Number(e[1]);
  }
  return { phase, exitCode };
}

/**
 * One GitHub review: included inline drafts as its comments (RIGHT side, on the head commit); general
 * ones and lines GitHub wouldn't take join the body under your summary.
 */
export function reviewPayload(r: Pick<PrReview, 'headSha' | 'drafts'>, event: ReviewEvent, summary: string): { commit_id: string; event: ReviewEvent; body: string; comments: { path: string; line: number; side: 'RIGHT'; body: string }[] } {
  const picked = r.drafts.filter((d) => d.include && d.body.trim());
  const comments = picked.filter((d) => d.inline && d.path && d.line).map((d) => ({ path: d.path!, line: d.line!, side: 'RIGHT' as const, body: d.body.trim() }));
  const general = picked.filter((d) => !(d.inline && d.path && d.line)).map((d) => d.body.trim());
  const body = [summary.trim(), ...general].filter(Boolean).join('\n\n---\n\n');
  return { commit_id: r.headSha, event, body, comments };
}
