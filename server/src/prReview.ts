// Local pull-request reviews (see shared/prReview.ts). A review is a worktree at the PR's head in one of
// your repos; Agent review runs that checkout's own sd-code-review (never the PR's copy) in it, as its
// own process group so Stop ends it and every agent it started; Submit review is the only thing that
// reaches GitHub.

import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { worktreePath, type Repo } from '../../shared/agents.ts';
import { commentableLines, draftsFrom, exitOutcome, mergeDrafts, readLog, reviewBranch, reviewPayload, type Claim, type Draft, type PrReview, type ReviewEvent, type Verdict } from '../../shared/prReview.ts';
import type { Db } from './db.ts';
import { cleanEnv } from './exec.ts';
import type { Git } from './git.ts';
import type { GitHub } from './github.ts';

const DOC = 'prreviews';
export const SKILL = path.join('.claude', 'skills', 'sd-code-review', 'run-review.py');
/** The re-runs Workbench offers; nothing else goes on the command line. */
const FLAGS = new Set(['--force', '--audit-all-files', '--resume']);

export class PrReviewError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The claims and verdicts a finished run left in `.sd-code-review/`. */
export function readFindings(dir: string): { claims: Claim[]; verdicts: Verdict[] } {
  const claims: Claim[] = [];
  const verdicts: Verdict[] = [];
  const json = (f: string): unknown => {
    try {
      return JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  };
  const isDir = (p: string) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (!isDir(dir)) return { claims, verdicts };
  for (const sub of readdirSync(dir)) {
    const subPath = path.join(dir, sub);
    if (!isDir(subPath)) continue;
    for (const entry of readdirSync(subPath)) {
      const p = path.join(subPath, entry);
      if (entry.endsWith('.json')) {
        const d = json(p) as { findings?: unknown } | unknown[] | null;
        const list = Array.isArray(d) ? d : Array.isArray((d as { findings?: unknown })?.findings) ? ((d as { findings: unknown[] }).findings) : [];
        for (const f of list) if (f && typeof (f as Claim).claim_id === 'string') claims.push(f as Claim);
      } else if (isDir(path.join(p, 'validation'))) {
        for (const v of readdirSync(path.join(p, 'validation'))) {
          if (!v.endsWith('.json')) continue;
          const d = json(path.join(p, 'validation', v)) as Verdict | null;
          if (d && typeof d.claim_id === 'string' && typeof d.verdict === 'string') verdicts.push(d);
        }
      }
    }
  }
  return { claims, verdicts };
}

/** The folders a sparse review checks out: the PR's files' top two levels, and the repo's defaults. */
export function reviewDirs(files: readonly string[], defaults: readonly string[]): string[] {
  const dirs = new Set(defaults);
  for (const f of files) {
    const parts = f.split('/').slice(0, -1);
    if (parts.length > 0) dirs.add(parts.slice(0, 2).join('/'));
  }
  // A folder inside another one is already there.
  const all = [...dirs].sort();
  return all.filter((d) => !all.some((o) => o !== d && d.startsWith(`${o}/`)));
}

type Spawner = (cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; out: number }) => ChildProcess;

export class PrReviewService {
  private list: PrReview[] = [];
  private readonly procs = new Map<string, ChildProcess>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Workbench is stopping: nothing more is saved. */
  private closed = false;
  private readonly deps: {
    db: Db;
    dataDir: string;
    git: Git;
    github: GitHub;
    /** Repos that make worktrees, with their GitHub owner/name. */
    repoFor: (slug: string) => Promise<Repo | null>;
    onChange: (list: PrReview[]) => void;
    python?: string;
    spawn?: Spawner;
    pollMs?: number;
    now?: () => Date;
  };

  constructor(deps: PrReviewService['deps']) {
    this.deps = deps;
    const doc = deps.db.getDoc(DOC) as { reviews?: unknown } | null;
    this.list = Array.isArray(doc?.reviews) ? (doc.reviews as PrReview[]) : [];
    // A run Workbench lost in a restart is stopped; one being made never finished.
    this.list = this.list.map((r) => {
      let next = r;
      if (r.run?.status === 'running') next = { ...next, run: { ...r.run, ...exitOutcome(null), endedAt: r.run.endedAt ?? this.now().toISOString() } };
      if (r.status === 'preparing') next = { ...next, status: 'failed', note: 'Workbench restarted while making its worktree. Remove it and start again.' };
      return next;
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  get(): PrReview[] {
    return this.list;
  }

  find(id: string): PrReview {
    const r = this.list.find((x) => x.id === id);
    if (!r) throw new PrReviewError(404, 'No such review.');
    return r;
  }

  /** A review for a pull request: the one there is, or a new worktree at its head (made in the background). */
  async start(repoSlug: string, url: string): Promise<PrReview> {
    const open = this.list.find((r) => r.url === url && r.status !== 'failed');
    if (open) return open;
    const repo = await this.deps.repoFor(repoSlug);
    if (!repo) throw new PrReviewError(400, `None of your projects’ checkouts is ${repoSlug} with a worktree factory. Add one in the project’s environments.`);
    if (!existsSync(path.join(repo.path, SKILL))) throw new PrReviewError(400, `Your ${repo.name} checkout has no sd-code-review skill (${SKILL}).`);
    const pr = await this.deps.github.prDetails(repo.path, url);
    const branch = reviewBranch(pr.number);
    const r: PrReview = {
      id: randomUUID(),
      url: pr.url,
      repo: repoSlug,
      number: pr.number,
      title: pr.title,
      repoId: repo.id,
      base: pr.base,
      headRef: pr.headRef,
      headSha: pr.headSha,
      branch,
      worktree: worktreePath(repo, branch),
      status: 'preparing',
      note: 'Starting',
      createdAt: this.now().toISOString(),
      run: null,
      drafts: [],
      submitted: null,
    };
    this.save([...this.list.filter((x) => x.url !== url), r]);
    const dirs = repo.sparse ? reviewDirs(pr.files, repo.defaultDirs) : [];
    void this.deps.git
      .addReviewWorktree(repo, { number: pr.number, base: pr.base, headSha: pr.headSha }, branch, r.worktree, dirs, (note) => this.patch(r.id, { note }))
      .then(
        () => this.patch(r.id, { status: 'ready', note: null }),
        (err: Error) => this.patch(r.id, { status: 'failed', note: err.message }),
      );
    return r;
  }

  /** Runs sd-code-review in the worktree. Only Workbench's own re-run flags are passed. */
  run(id: string, flags: string[], repo: Repo): PrReview {
    const r = this.find(id);
    if (r.status !== 'ready') throw new PrReviewError(400, 'Its worktree isn’t ready.');
    if (this.procs.has(id)) throw new PrReviewError(409, 'It’s already running.');
    const extra = flags.filter((f) => FLAGS.has(f));
    const script = path.join(repo.path, SKILL);
    if (!existsSync(script)) throw new PrReviewError(400, `Your ${repo.name} checkout has no sd-code-review skill.`);
    const logDir = path.join(this.deps.dataDir, 'reviews');
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const out = openSync(path.join(logDir, `${id}.out`), 'w', 0o600);
    const args = [script, '--no-comments', '--branch', r.branch, '--base-branch', `origin/${r.base}`, ...extra];
    const env = { ...cleanEnv(), PATH: `${process.env.HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}` };
    const spawner: Spawner = this.deps.spawn ?? ((cmd, a, o) => spawn(cmd, a, { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', o.out, o.out] }));
    const child = spawner(this.deps.python ?? 'python3', args, { cwd: r.worktree, env, out });
    closeSync(out);
    this.procs.set(id, child);
    const startedAt = this.now().toISOString();
    this.patch(id, { run: { status: 'running', startedAt, endedAt: null, phase: 'Starting', exitCode: null, flags: extra, message: null, retry: null, findings: null } });
    const log = path.join(r.worktree, '.sd-code-review', 'review.log');
    const poll = () => {
      const phase = readLog(tail(log)).phase;
      const cur = this.find(id);
      if (phase && cur.run?.status === 'running' && cur.run.phase !== phase) this.patch(id, { run: { ...cur.run, phase } });
    };
    this.timers.set(id, setInterval(poll, this.deps.pollMs ?? 5000));
    child.on('exit', (code, signal) => void this.finished(id, signal ? null : code, startedAt));
    child.on('error', (err) => {
      this.cleanup(id);
      if (this.closed) return;
      const cur = this.find(id);
      this.patch(id, { run: { ...cur.run!, status: 'failed', endedAt: this.now().toISOString(), message: `Couldn’t start python3: ${err.message}`, retry: { flag: '', label: 'Run again' } } });
    });
    return this.find(id);
  }

  private cleanup(id: string): void {
    const t = this.timers.get(id);
    if (t) clearInterval(t);
    this.timers.delete(id);
    this.procs.delete(id);
  }

  private async finished(id: string, processCode: number | null, startedAt: string): Promise<void> {
    this.cleanup(id);
    if (this.closed) return;
    const r = this.list.find((x) => x.id === id);
    if (!r || r.run?.startedAt !== startedAt) return;
    const logged = readLog(tail(path.join(r.worktree, '.sd-code-review', 'review.log')));
    const code = processCode === null ? null : (logged.exitCode ?? processCode);
    const outcome = exitOutcome(code);
    let drafts = r.drafts;
    let findings: number | null = null;
    if (code === 0) {
      const { claims, verdicts } = readFindings(path.join(r.worktree, '.sd-code-review'));
      const diff = await this.deps.git.reviewDiff(r.worktree, r.base, r.headSha).catch(() => '');
      const fresh = draftsFrom(claims, verdicts, commentableLines(diff), () => randomUUID());
      findings = fresh.length;
      drafts = mergeDrafts(r.drafts, fresh);
    }
    this.patch(id, { drafts, run: { ...r.run!, ...outcome, exitCode: code, phase: logged.phase ?? r.run!.phase, endedAt: this.now().toISOString(), findings } });
  }

  /** Ends the run and every agent it started (its process group). */
  stop(id: string): void {
    const child = this.procs.get(id);
    if (!child?.pid) throw new PrReviewError(400, 'It isn’t running.');
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }

  addDraft(id: string, d: { path?: unknown; line?: unknown; body?: unknown }): PrReview {
    const r = this.find(id);
    const body = typeof d.body === 'string' ? d.body.trim().slice(0, 20_000) : '';
    if (!body) throw new PrReviewError(400, 'A comment needs words.');
    const p = typeof d.path === 'string' && d.path ? d.path : null;
    const line = typeof d.line === 'number' && Number.isInteger(d.line) && d.line > 0 ? d.line : null;
    const draft: Draft = { id: randomUUID(), claimId: null, severity: 'you', path: p, line, inline: false, body, include: true, edited: true };
    return this.patch(id, { drafts: [...r.drafts, draft] });
  }

  /** Whether a draft can go on its line is worked out when it's sent. */
  editDraft(id: string, draftId: string, p: { body?: unknown; include?: unknown }): PrReview {
    const r = this.find(id);
    if (!r.drafts.some((d) => d.id === draftId)) throw new PrReviewError(404, 'No such draft.');
    return this.patch(id, {
      drafts: r.drafts.map((d) =>
        d.id !== draftId ? d : { ...d, ...(typeof p.body === 'string' ? { body: p.body.slice(0, 20_000), edited: true } : {}), ...(typeof p.include === 'boolean' ? { include: p.include } : {}) },
      ),
    });
  }

  deleteDraft(id: string, draftId: string): PrReview {
    const r = this.find(id);
    return this.patch(id, { drafts: r.drafts.filter((d) => d.id !== draftId) });
  }

  /** One GitHub review from the included drafts. Request changes needs a summary, as on GitHub. */
  async submit(id: string, event: ReviewEvent, summary: string): Promise<PrReview> {
    const r = this.find(id);
    if (r.status !== 'ready') throw new PrReviewError(400, 'Its worktree isn’t ready.');
    if (event === 'REQUEST_CHANGES' && !summary.trim()) throw new PrReviewError(400, 'Request changes needs a summary.');
    // Lines are checked against the diff now, so a line draft you wrote goes inline when it can.
    const diff = await this.deps.git.reviewDiff(r.worktree, r.base, r.headSha).catch(() => '');
    const lines = commentableLines(diff);
    const drafts = r.drafts.map((d) => ({ ...d, inline: d.path !== null && d.line !== null && (lines.get(d.path)?.has(d.line) ?? false) }));
    const payload = reviewPayload({ headSha: r.headSha, drafts }, event, summary);
    if (event === 'COMMENT' && !payload.body && payload.comments.length === 0) throw new PrReviewError(400, 'Nothing to send: add a summary or keep a comment.');
    const url = await this.deps.github.submitReview(r.worktree, r.repo, r.number, payload);
    return this.patch(id, { drafts, submitted: { at: this.now().toISOString(), event, url } });
  }

  /** Removes the review, its worktree and its branch. Refused while it runs. */
  async remove(id: string, repo: Repo | null): Promise<void> {
    const r = this.find(id);
    if (this.procs.has(id)) throw new PrReviewError(400, 'Stop the agent review first.');
    if (r.status === 'preparing') throw new PrReviewError(400, 'Wait until its worktree is made.');
    if (repo && existsSync(r.worktree)) await this.deps.git.removeReviewWorktree(repo, r.worktree, r.branch);
    this.save(this.list.filter((x) => x.id !== id));
  }

  /** Workbench is stopping: running reviews end too, and say so. */
  shutdown(): void {
    this.closed = true;
    for (const [id, child] of this.procs) {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
      this.cleanup(id);
    }
  }

  private patch(id: string, p: Partial<PrReview>): PrReview {
    let next: PrReview | null = null;
    this.save(
      this.list.map((x) => {
        if (x.id !== id) return x;
        next = { ...x, ...p };
        return next;
      }),
    );
    if (!next) throw new PrReviewError(404, 'No such review.');
    return next;
  }

  private save(list: PrReview[]): void {
    this.list = list;
    this.deps.db.setDoc(DOC, { reviews: list });
    this.deps.onChange(list);
  }
}

/** The end of a log file: phases and the exit line are near the end. */
function tail(file: string, bytes = 64 * 1024): string {
  try {
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(bytes, size));
      readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
      return buf.toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}
