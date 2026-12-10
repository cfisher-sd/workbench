import { useEffect, useState } from 'react';
import type { JiraTransition } from '../../../shared/jira.ts';
import type { WrapJira, WrapSlack, WrapUp } from '../../../shared/wrapup.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';

const WHY: Record<WrapUp['trigger'], string> = { merged: 'Its pull request merged', done: 'You marked it done', manual: 'You asked to wrap it up' };

/** Follow-ups once work is done: each step goes out only when you press its button. */
export function WrapUpCard({ w, now }: { w: WrapUp; now: number }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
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
  return (
    <div className="card wrapup">
      <div className="session-head">
        <div>
          <strong>Wrap up: {w.title}</strong>
          <p className="muted small">
            {WHY[w.trigger]} · {ago(w.createdAt, now)}
            {w.pr && (
              <>
                {' · '}
                <a href={w.pr.url} target="_blank" rel="noreferrer">
                  PR #{w.pr.number}
                </a>
              </>
            )}
            . Nothing is sent until you press its button.
          </p>
        </div>
        <button type="button" className="btn small" disabled={busy !== null} onClick={() => void act('dismiss', () => api.dismissWrapUp(w.id))}>
          {w.jira.some((j) => j.result) || w.slack.some((s) => s.result) || w.closeTask?.result ? 'Done' : 'Dismiss'}
        </button>
      </div>
      {w.jira.map((j) => (
        <JiraStep key={j.key} w={w} j={j} busy={busy === `jira:${j.key}`} disabled={busy !== null} act={act} />
      ))}
      {w.slack.map((s, i) => (
        <SlackStep key={s.permalink} w={w} s={s} index={i} busy={busy === `slack:${i}`} disabled={busy !== null} act={act} />
      ))}
      {w.closeTask && (
        <div className="wrap-step">
          <div>
            <span className="pill">Task</span> Mark “<a onClick={() => go({ kind: 'tab', tab: 'tasks', focus: w.closeTask!.itemId })}>{w.closeTask.title}</a>” done
          </div>
          {w.closeTask.result ? (
            <span className="muted small">{w.closeTask.result}</span>
          ) : (
            <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => void act('close', () => api.closeWrapUpTask(w.id))}>
              {busy === 'close' ? 'Closing…' : 'Mark done'}
            </button>
          )}
        </div>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

type Act = (name: string, f: () => Promise<unknown>) => Promise<void>;

function JiraStep({ w, j, busy, disabled, act }: { w: WrapUp; j: WrapJira; busy: boolean; disabled: boolean; act: Act }) {
  const [moves, setMoves] = useState<JiraTransition[] | null>(null);
  const [move, setMove] = useState('');
  const [comment, setComment] = useState(j.comment);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (j.result) return;
    api.jiraTransitions(j.key).then(
      (t) => {
        setMoves(t);
        // Work that's finished usually goes to a done status: pick the first, you can change it.
        setMove(t.find((x) => x.category === 'done')?.id ?? '');
      },
      (e: Error) => setLoadError(e.message),
    );
  }, [j.key, j.result]);
  const picked = moves?.find((m) => m.id === move);
  return (
    <div className="wrap-step">
      <div className="wrap-body">
        <div>
          <span className="pill">Jira</span>{' '}
          {j.url ? (
            <a href={j.url} target="_blank" rel="noreferrer">
              {j.key}
            </a>
          ) : (
            j.key
          )}{' '}
          {j.summary} <span className="muted small">({j.status || 'status unknown'})</span>
        </div>
        {j.result ? (
          <p className="muted small">{j.result}</p>
        ) : (
          <>
            <label className="small">
              Move to{' '}
              <select value={move} onChange={(e) => setMove(e.target.value)} disabled={!moves}>
                <option value="">Leave it {j.status ? `in ${j.status}` : 'as it is'}</option>
                {moves?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name === m.to ? m.to : `${m.name} → ${m.to}`}
                  </option>
                ))}
              </select>
            </label>
            {loadError && <p className="error small">Couldn’t load its statuses: {loadError}</p>}
            <textarea className="wrap-text" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comment (leave empty for none)" />
          </>
        )}
      </div>
      {!j.result && (
        <button
          type="button"
          className="btn small primary"
          disabled={disabled || (!move && !comment.trim())}
          onClick={() => void act(`jira:${j.key}`, () => api.wrapUpJira(w.id, { key: j.key, transitionId: move || null, transitionName: picked?.to ?? null, comment }))}
        >
          {busy ? 'Sending…' : move && comment.trim() ? 'Move and comment' : move ? 'Move' : 'Comment'}
        </button>
      )}
    </div>
  );
}

function SlackStep({ w, s, index, busy, disabled, act }: { w: WrapUp; s: WrapSlack; index: number; busy: boolean; disabled: boolean; act: Act }) {
  const [text, setText] = useState(s.text);
  return (
    <div className="wrap-step">
      <div className="wrap-body">
        <div>
          <span className="pill">Slack</span> Reply in the thread:{' '}
          <a href={s.permalink} target="_blank" rel="noreferrer">
            {s.label}
          </a>
        </div>
        {s.result ? <p className="muted small">{s.result}</p> : <textarea className="wrap-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} />}
      </div>
      {!s.result && (
        <button type="button" className="btn small primary" disabled={disabled || !text.trim()} onClick={() => void act(`slack:${index}`, () => api.wrapUpSlack(w.id, index, text))}>
          {busy ? 'Sending…' : 'Send reply'}
        </button>
      )}
    </div>
  );
}
