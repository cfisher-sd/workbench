import { useEffect, useRef, useState } from 'react';
import type { Session } from '../../../shared/agents.ts';
import type { Score } from '../../../shared/planScore.ts';
import { localDay, type PlanEntry, type PlanMark, type PlanSource, type PlanState, type When } from '../../../shared/plan.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';

const WHEN: { when: When; title: string }[] = [
  { when: 'now', title: 'Now' },
  { when: 'today', title: 'Today' },
  { when: 'this-week', title: 'This week' },
];

const KIND_LABEL: Record<PlanSource['kind'], string> = { meeting: 'Meeting', task: 'Task', jira: 'Jira', session: 'Session', review: 'Review', slack: 'Slack' };

/**
 * Plan my day: a headless Claude run reads the day and answers with what needs you and a schedule. There's
 * no session to watch or close; the card shows the plan when it's done.
 */
export function DayPlan({ plan, sessions }: { plan: PlanState; sessions: readonly Session[] }) {
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();
  const p = plan.plan;
  const stale = p && p.day !== localDay(new Date());
  const start = () => api.planDay().then(() => setError(null), (e: Error) => setError(e.message));

  return (
    <div className="card day-plan">
      <div className="session-head">
        <div>
          <strong>{p && !stale ? 'Your day plan' : 'Plan my day'}</strong>
          <p className="muted small">
            {plan.running
              ? `Claude is going through your tasks, tickets, sessions, reviews and Slack… started ${ago(plan.startedAt!, now)}. Usually a minute or two.`
              : p
                ? `Made ${ago(plan.finishedAt!, now)}${stale ? ` (for ${p.day})` : ''}${plan.detail ? ` · ${plan.detail}` : ''}`
                : 'Claude reads your tasks, Jira, sessions, reviews, Slack and calendar, then lists what needs you, in order, with a schedule for the rest of today.'}
          </p>
        </div>
        <button type="button" className={`btn small${p && !stale ? '' : ' primary'}`} disabled={plan.running} onClick={() => void start()}>
          {plan.running ? 'Planning…' : p ? 'Plan again' : 'Plan my day'}
        </button>
      </div>
      {(error || plan.error) && <p className="error small">{error ?? `The last run failed: ${plan.error}`}</p>}
      {p && (
        <>
          {p.summary && <p className="plan-summary">{p.summary}</p>}
          {WHEN.map(({ when, title }) => {
            const entries = p.attention.filter((e) => e.when === when);
            if (entries.length === 0) return null;
            return (
              <div key={when}>
                <h3 className="plan-when">{title}</h3>
                <ul className="plan-list">
                  {entries.map((e) => (
                    <PlanRow key={e.source.ref} e={e} mark={p.marks?.[e.source.ref] ?? null} sessions={sessions} onError={setError} />
                  ))}
                </ul>
              </div>
            );
          })}
          {p.attention.length === 0 && <p className="muted small">Nothing needs you right now.</p>}
          {p.schedule.length > 0 && (
            <details className="plan-schedule" open={!stale}>
              <summary className="small">Schedule</summary>
              <ul>
                {p.schedule.map((b) => (
                  <li key={`${b.start}-${b.label}`} className="small">
                    <span className="plan-time">
                      {b.start}–{b.end}
                    </span>{' '}
                    {b.label}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {p.proposalId && <p className="muted small">It also proposed tasks you don’t have yet: see Proposed below.</p>}
        </>
      )}
    </div>
  );
}

function PlanRow({ e, mark, sessions, onError }: { e: PlanEntry; mark: PlanMark | null; sessions: readonly Session[]; onError: (m: string) => void }) {
  const s = e.source;
  const [busy, setBusy] = useState(false);
  const session = s.kind === 'session' ? sessions.find((x) => x.id === s.id) : undefined;
  const reviewChat = s.kind === 'review' ? sessions.find((x) => x.pr?.url === s.url) : undefined;
  const open = () => {
    if (s.kind === 'task' && s.id) go({ kind: 'tab', tab: 'tasks', focus: s.id });
    else if (session) go({ kind: 'tab', tab: session.kind === 'chat' ? 'assistant' : 'agents', focus: session.id });
    else if (reviewChat) go({ kind: 'tab', tab: 'assistant', focus: reviewChat.id });
  };
  const chat = async () => {
    setBusy(true);
    try {
      const c = await api.reviewChat(s.url!);
      go({ kind: 'tab', tab: 'assistant', focus: c.id });
    } catch (err) {
      onError((err as Error).message);
    }
    setBusy(false);
  };
  // Pressing the mark it has clears it.
  // Any card folds and opens from its header. Unmarked ones start open, marked ones folded; marking or
  // clearing goes back to that.
  const [folded, setFolded] = useState<boolean | null>(null);
  const setMark = (m: PlanMark) => {
    setFolded(null);
    return api.markPlan(s.ref, mark === m ? null : m).catch((err: Error) => onError(err.message));
  };
  const collapsed = folded ?? mark !== null;
  return (
    <li className={`plan-row${mark ? ` ${mark}` : ''}${collapsed ? ' collapsed' : ''}`}>
      <div className="plan-row-head">
        {e.score && <ScoreBadge score={e.score} />}
        <button type="button" className="plan-row-title plan-toggle" aria-expanded={!collapsed} onClick={() => setFolded(!collapsed)}>
          <span className="plan-caret" aria-hidden="true">
            {collapsed ? '▸' : '▾'}
          </span>{' '}
          <span className="pill">{KIND_LABEL[s.kind]}</span> <strong>{s.title}</strong>
        </button>
        <div className="row-actions plan-marks">
          <button type="button" className={`btn small${mark === 'done' ? ' on' : ''}`} aria-pressed={mark === 'done'} onClick={() => void setMark('done')}>
            Done
          </button>
          <button type="button" className={`btn small${mark === 'ignored' ? ' on' : ''}`} aria-pressed={mark === 'ignored'} onClick={() => void setMark('ignored')}>
            Ignore
          </button>
        </div>
      </div>
      <div className="plan-row-body">
        <div>
          <p className="small">{e.action}</p>
          <p className="muted small">{e.why}</p>
        </div>
        <div className="row-actions">
          {(s.kind === 'task' || session || reviewChat) && (
            <button type="button" className="btn small" onClick={open}>
              {reviewChat ? 'Open chat' : 'Open'}
            </button>
          )}
          {s.kind === 'review' && !reviewChat && s.url && (
            <button type="button" className="btn small" disabled={busy} onClick={() => void chat()}>
              {busy ? 'Starting…' : 'Review in chat'}
            </button>
          )}
          {s.url && (
            <a className="btn small" href={s.url} target="_blank" rel="noreferrer">
              {s.kind === 'slack' ? 'Open in Slack' : s.kind === 'meeting' ? 'Join' : s.kind === 'jira' ? 'Open in Jira' : 'Open PR'}
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

/** The score's number; pressing it shows what it's made of, until you press elsewhere or Escape. */
function ScoreBadge({ score }: { score: Score }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (ev: MouseEvent) => !ref.current?.contains(ev.target as Node) && setOpen(false);
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="score-badge" ref={ref}>
      <button type="button" className="plan-score" aria-expanded={open} aria-label={`Score ${score.total}: show why`} onClick={() => setOpen(!open)}>
        {score.total}
      </button>
      {open && (
        <div className="score-pop" role="dialog" aria-label="Score">
          <ScoreParts score={score} />
        </div>
      )}
    </div>
  );
}

/** What a score is made of, biggest part first. */
function ScoreParts({ score }: { score: Score }) {
  if (score.parts.length === 0) return <p className="muted small">Score 0: nothing Workbench knows makes it urgent.</p>;
  return (
    <table className="score-parts small">
      <tbody>
        {[...score.parts]
          .sort((a, b) => b.points - a.points)
          .map((p, n) => (
            <tr key={n} className={p.label.startsWith('Claude:') ? 'by-claude' : undefined}>
              <td className="score-points">{p.points > 0 ? `+${p.points}` : p.points}</td>
              <td>{p.label}</td>
            </tr>
          ))}
        <tr className="score-total">
          <td className="score-points">{score.total}</td>
          <td>total{score.parts.reduce((n, p) => n + p.points, 0) !== score.total ? ' (held to 0–100)' : ''}</td>
        </tr>
      </tbody>
    </table>
  );
}
