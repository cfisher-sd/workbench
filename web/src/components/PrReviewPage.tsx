import { useState } from 'react';
import type { Draft, PrReview, ReviewEvent } from '../../../shared/prReview.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';

const EVENTS: { event: ReviewEvent; label: string }[] = [
  { event: 'COMMENT', label: 'Comment' },
  { event: 'REQUEST_CHANGES', label: 'Request changes' },
  { event: 'APPROVE', label: 'Approve' },
];

/**
 * A pull request reviewed locally: its worktree, the agent review (sd-code-review), the drafts it made or
 * you wrote, and Submit review, the only thing that reaches GitHub.
 */
export function PrReviewPage({ r }: { r: PrReview }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRun, setConfirmRun] = useState<string[] | null>(null);
  const [summary, setSummary] = useState('');
  const [event, setEvent] = useState<ReviewEvent>('COMMENT');
  const [newBody, setNewBody] = useState('');
  const now = Date.now();
  const act = async (name: string, f: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };
  const run = r.run;
  const running = run?.status === 'running';
  const kept = r.drafts.filter((d) => d.include);

  return (
    <section className="page">
      <div className="page-head">
        <h1>
          Review {r.repo}#{r.number}
        </h1>
        <div className="row-actions">
          <a className="btn small" href={r.url} target="_blank" rel="noreferrer">
            Open on GitHub
          </a>
          <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'assistant' })}>
            Back
          </button>
        </div>
      </div>
      <p>
        <strong>{r.title}</strong>
      </p>
      <p className="muted small">
        {r.headRef} → {r.base} · head {r.headSha.slice(0, 8)} · worktree {r.worktree}
        {r.status === 'preparing' && ` · ${r.note ?? 'Making the worktree'}…`}
      </p>
      {r.status === 'failed' && <p className="error">{r.note}</p>}
      {error && <p className="error">{error}</p>}

      <div className="card">
        <div className="session-head">
          <div>
            <strong>Agent review</strong>
            <p className="muted small">
              {!run
                ? 'Runs your checkout’s sd-code-review on this pull request with --no-comments: nothing reaches GitHub. It takes 5 to 30 minutes or more and runs several Opus agents.'
                : running
                  ? `${run.phase ?? 'Starting'} · started ${ago(run.startedAt, now)}`
                  : run.status === 'done'
                    ? `Finished ${ago(run.endedAt!, now)}: ${run.findings ?? 0} upheld finding${run.findings === 1 ? '' : 's'}.`
                    : `${run.message ?? 'It stopped.'} ${run.endedAt ? `(${ago(run.endedAt, now)})` : ''}`}
            </p>
          </div>
          <div className="row-actions">
            {running ? (
              <button type="button" className="btn small danger" disabled={busy !== null} onClick={() => void act('stop', () => api.stopPrReview(r.id))}>
                Stop
              </button>
            ) : (
              <>
                {run?.retry && run.retry.flag && (
                  <button type="button" className="btn small primary" disabled={busy !== null || r.status !== 'ready'} onClick={() => setConfirmRun([run.retry!.flag])}>
                    {run.retry.label}
                  </button>
                )}
                <button type="button" className={`btn small${run ? '' : ' primary'}`} disabled={busy !== null || r.status !== 'ready'} onClick={() => setConfirmRun([])}>
                  {run ? 'Run again' : 'Run agent review'}
                </button>
              </>
            )}
          </div>
        </div>
        {confirmRun && (
          <div className="finish-box">
            <p className="small">
              This starts sd-code-review{confirmRun.length ? ` with ${confirmRun.join(' ')}` : ''}. It can take half an hour and costs several dollars of Claude usage. Its upheld findings become drafts here.
            </p>
            <div className="row-actions">
              <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => void act('run', () => api.runPrReview(r.id, confirmRun).then(() => setConfirmRun(null)))}>
                Start it
              </button>
              <button type="button" className="btn small" onClick={() => setConfirmRun(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <h2>Drafts ({kept.length} of {r.drafts.length} kept)</h2>
      {r.drafts.length === 0 && <p className="muted small">No drafts yet. Run the agent review, or write one below.</p>}
      <ul className="draft-list">
        {r.drafts.map((d) => (
          <DraftRow key={d.id} r={r} d={d} onError={setError} />
        ))}
      </ul>
      <div className="draft-new">
        <textarea rows={2} value={newBody} onChange={(e) => setNewBody(e.target.value)} placeholder="A general comment (goes in the review’s body)" />
        <button type="button" className="btn small" disabled={!newBody.trim() || busy !== null} onClick={() => void act('add', () => api.addPrDraft(r.id, { body: newBody }).then(() => setNewBody('')))}>
          Add comment
        </button>
      </div>

      <h2>Submit review</h2>
      {r.submitted ? (
        <p>
          Sent as {EVENTS.find((e) => e.event === r.submitted!.event)?.label} {ago(r.submitted.at, now)}.{' '}
          {r.submitted.url && (
            <a href={r.submitted.url} target="_blank" rel="noreferrer">
              See it on GitHub
            </a>
          )}
        </p>
      ) : (
        <div className="submit-box">
          <textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Summary (the review’s body; needed to request changes)" />
          <div className="row-actions">
            <select value={event} onChange={(e) => setEvent(e.target.value as ReviewEvent)}>
              {EVENTS.map((e) => (
                <option key={e.event} value={e.event}>
                  {e.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn small primary" disabled={busy !== null || r.status !== 'ready'} onClick={() => void act('submit', () => api.submitPrReview(r.id, event, summary))}>
              {busy === 'submit' ? 'Sending…' : `Submit review (${kept.length} comment${kept.length === 1 ? '' : 's'})`}
            </button>
          </div>
          <p className="muted small">Kept drafts on a line in the diff go on that line; the rest go in the body, under your summary.</p>
        </div>
      )}

      <div className="row-actions">
        <button type="button" className="btn small danger" disabled={busy !== null || running || r.status === 'preparing'} onClick={() => void act('remove', () => api.removePrReview(r.id).then(() => go({ kind: 'tab', tab: 'assistant' })))}>
          Remove review and worktree
        </button>
      </div>
    </section>
  );
}

function DraftRow({ r, d, onError }: { r: PrReview; d: Draft; onError: (m: string | null) => void }) {
  const [body, setBody] = useState(d.body);
  const call = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));
  const where = d.path ? `${d.path}${d.line ? `:${d.line}` : ''}` : 'General';
  return (
    <li className={`draft-row${d.include ? '' : ' off'}`}>
      <div className="draft-head small">
        <label className="check">
          <input type="checkbox" checked={d.include} disabled={r.submitted !== null} onChange={(e) => void call(api.editPrDraft(r.id, d.id, { include: e.target.checked }))} /> Keep
        </label>
        <span className="pill">{d.severity}</span>
        <code>{where}</code>
        {d.path && !d.inline && <span className="muted"> (not in the diff: goes in the body)</span>}
        {d.edited && d.claimId && <span className="muted"> · edited</span>}
      </div>
      <textarea rows={Math.min(12, Math.max(3, body.split('\n').length))} value={body} disabled={r.submitted !== null} onChange={(e) => setBody(e.target.value)} onBlur={() => body !== d.body && void call(api.editPrDraft(r.id, d.id, { body }))} />
      {!r.submitted && (
        <button type="button" className="btn small" onClick={() => void call(api.deletePrDraft(r.id, d.id))}>
          Delete
        </button>
      )}
    </li>
  );
}
