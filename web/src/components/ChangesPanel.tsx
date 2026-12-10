import { useEffect, useState } from 'react';
import { isMerged, type BranchChanges, type FileChange, type Session } from '../../../shared/agents.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';

/** A pull request's state, as a chip. */
export function PrChip({ s }: { s: Session }) {
  if (!s.pr) return null;
  const { state, draft, number, url } = s.pr;
  const label = state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : draft ? 'draft' : 'open';
  return (
    <a className={`pill pr-${label}`} href={url} target="_blank" rel="noreferrer" title={s.pr.title}>
      PR #{number} {label}
    </a>
  );
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * What the session's branch holds, its pull request, and Finish. Loads the branch and looks the pull
 * request up on GitHub when it opens.
 */
export function ChangesPanel({ s, onFinish }: { s: Session; onFinish: (note: string | null) => void }) {
  const [changes, setChanges] = useState<BranchChanges | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(true);
  const [finishing, setFinishing] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    const [c, pr] = await Promise.allSettled([api.changes(s.id), api.refreshPr(s.id)]);
    if (c.status === 'fulfilled') {
      setChanges(c.value);
      setTitle((t) => t || c.value.draft.title);
      setBody((b) => b || c.value.draft.body);
    } else setError(c.reason instanceof Error ? c.reason.message : String(c.reason));
    if (pr.status === 'rejected') setNotice(`Couldn’t check GitHub: ${pr.reason instanceof Error ? pr.reason.message : String(pr.reason)}`);
    setLoading(false);
  };
  useEffect(() => {
    void load();
  }, [s.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (name: string, p: () => Promise<unknown>, after?: string) => {
    setBusy(name);
    setError(null);
    setNotice(null);
    try {
      await p();
      if (after) setNotice(after);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };

  const now = Date.now();
  const merged = isMerged(s, changes);
  const c = changes;

  return (
    <div className="changes">
      <div className="changes-head">
        {c ? (
          <p className="small">
            <strong>{plural(c.ahead, 'commit')}</strong> on <code>{s.branch}</code> that {c.ahead === 1 ? 'isn’t' : 'aren’t'} on <code>{c.base}</code>
            {c.behind > 0 && <> · {c.base} has moved on by {plural(c.behind, 'commit')}</>}
            {c.uncommitted > 0 && (
              <>
                {' '}
                · <span className="warn-text">{plural(c.uncommitted, 'uncommitted change')}</span>
              </>
            )}
            {' · '}
            {c.remote === null ? 'not pushed' : c.remote.ahead > 0 ? <span className="warn-text">{plural(c.remote.ahead, 'commit')} not pushed</span> : 'pushed'}
          </p>
        ) : (
          <p className="small muted">{loading ? 'Reading the branch…' : ' '}</p>
        )}
        <button type="button" className="btn small" disabled={loading || busy !== null} onClick={() => void load()}>
          {loading ? 'Checking…' : 'Refresh'}
        </button>
      </div>
      {c && c.head !== s.branch && <p className="error small">The worktree is on {c.head ? <code>{c.head}</code> : 'a detached HEAD'}, not <code>{s.branch}</code>. Workbench works with {s.branch}.</p>}
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted small">{notice}</p>}

      {merged && (
        <div className="finish-box">
          <p>
            <strong>{s.pr?.state === 'MERGED' ? `Pull request #${s.pr.number} is merged.` : 'Everything on this branch is in the base already.'}</strong> Finish closes Claude and removes this session, its worktree and its branch. The conversation stays in Claude’s history.
          </p>
          {finishing ? (
            <div className="row-actions">
              <button type="button" className="btn danger small" disabled={busy !== null} onClick={() => void act('finish', () => api.finishSession(s.id).then((r) => onFinish(r.note)))}>
                {busy === 'finish' ? 'Finishing…' : 'Yes, finish'}
              </button>
              <button type="button" className="btn small" onClick={() => setFinishing(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="row-actions">
              <button type="button" className="btn small" title="Draft the follow-ups in Jira and Slack, and close its task" onClick={() => void act('wrap', () => api.startWrapUp({ sessionId: s.id }).then(() => go({ kind: 'tab', tab: 'assistant' })))}>
                Wrap up
              </button>
              <button type="button" className="btn primary small" onClick={() => setFinishing(true)}>
                Finish…
              </button>
            </div>
          )}
        </div>
      )}

      <h2>Pull request</h2>
      {s.pr ? (
        <div className="pr-box">
          <p>
            <PrChip s={s} />{' '}
            <a href={s.pr.url} target="_blank" rel="noreferrer">
              {s.pr.title || s.pr.url}
            </a>{' '}
            <span className="muted small">checked {ago(s.pr.checkedAt, now)}</span>
          </p>
          {s.pr.state === 'OPEN' && c?.remote && c.remote.ahead > 0 && (
            <button type="button" className="btn primary small" disabled={busy !== null} onClick={() => void act('push', () => api.pushBranch(s.id), 'Pushed.')}>
              {busy === 'push' ? 'Pushing…' : `Push ${plural(c.remote.ahead, 'new commit')}`}
            </button>
          )}
          {s.pr.state === 'CLOSED' && <p className="muted small">It was closed without merging. Remove the session when you’re done with it.</p>}
        </div>
      ) : c && c.ahead === 0 ? (
        <p className="muted small">
          Nothing committed on the branch yet{c.uncommitted > 0 ? `; ${plural(c.uncommitted, 'change')} waiting` : ''}. Ask Claude to commit when the work’s ready.
        </p>
      ) : c ? (
        <form
          className="pr-form"
          onSubmit={(e) => {
            e.preventDefault();
            void act('open', () => api.openPr(s.id, { title, body, draft }), 'Pull request opened.');
          }}
        >
          <label htmlFor="pr-title">Title</label>
          <input id="pr-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <label htmlFor="pr-body">Description</label>
          <textarea id="pr-body" rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
          <label className="check">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft
          </label>
          {c.uncommitted > 0 && <p className="warn-text small">{plural(c.uncommitted, 'uncommitted change')} won’t be in it. Ask Claude to commit first, or let Claude open it.</p>}
          <div className="row-actions wrap">
            <button type="submit" className="btn primary small" disabled={busy !== null || !title.trim()}>
              {busy === 'open' ? 'Pushing and opening…' : 'Push and open pull request'}
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy !== null || !s.terminal}
              title={s.terminal ? 'Claude commits what’s left, pushes and opens it, writing the description itself' : 'Resume Claude first'}
              onClick={() => void act('ask', () => api.askForPr(s.id), 'Asked Claude in the terminal. Refresh once it says the pull request is open.')}
            >
              Ask Claude to open it
            </button>
          </div>
        </form>
      ) : null}

      {c && c.files.length > 0 && (
        <>
          <h2>Files ({c.files.length})</h2>
          <ul className="file-list">
            {c.files.map((f) => (
              <FileRow key={f.path} sessionId={s.id} f={f} />
            ))}
          </ul>
        </>
      )}
      {c && c.commits.length > 0 && (
        <>
          <h2>Commits</h2>
          <ul className="commit-list">
            {c.commits.map((x) => (
              <li key={x.sha}>
                <code>{x.sha.slice(0, 8)}</code> {x.subject} <span className="muted small">{ago(x.at, now)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const STATUS: Record<FileChange['status'], string> = { A: 'added', M: 'changed', D: 'deleted', T: 'type changed', '?': 'new, not added' };

function FileRow({ sessionId, f }: { sessionId: string; f: FileChange }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<{ text: string; cut: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    setOpen(!open);
    if (!open && !diff) {
      try {
        setDiff(await api.diff(sessionId, f.path));
      } catch (e) {
        setError((e as Error).message);
      }
    }
  };
  return (
    <li>
      <button type="button" className="file-row" aria-expanded={open} onClick={() => void toggle()}>
        <span className={`file-status fs-${f.status === '?' ? 'u' : f.status}`} title={STATUS[f.status]}>
          {f.status === '?' ? 'U' : f.status}
        </span>
        <code className="file-path">{f.path}</code>
        <span className="file-counts">
          {f.added !== null && <span className="diff-add">+{f.added}</span>} {f.removed !== null && <span className="diff-del">−{f.removed}</span>}
        </span>
      </button>
      {open && (error ? <p className="error small">{error}</p> : diff ? <Diff text={diff.text} cut={diff.cut} /> : <p className="muted small">Loading…</p>)}
    </li>
  );
}

function Diff({ text, cut }: { text: string; cut: boolean }) {
  if (!text) return <p className="muted small">No text differences (a binary file, or only its mode changed).</p>;
  const lines = text.split('\n');
  // The header lines (diff --git, index, ---/+++) add nothing here.
  const start = Math.max(0, lines.findIndex((l) => l.startsWith('@@')));
  return (
    <pre className="diff">
      {lines.slice(start).map((l, i) => (
        <span key={i} className={l.startsWith('@@') ? 'diff-hunk' : l.startsWith('+') ? 'diff-add' : l.startsWith('-') ? 'diff-del' : undefined}>
          {l}
          {'\n'}
        </span>
      ))}
      {cut && <span className="muted">…cut here: the diff is too long to show whole.</span>}
    </pre>
  );
}
