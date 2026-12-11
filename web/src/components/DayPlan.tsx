import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Session } from '../../../shared/agents.ts';
import type { Score } from '../../../shared/planScore.ts';
import { localDay, type PlanEntry, type PlanMark, type PlanSource, type PlanState, type When } from '../../../shared/plan.ts';
import { api } from '../api.ts';
import { SlackLink } from './SlackLink.tsx';
import { TodayButton } from '../today.tsx';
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
export function DayPlan({ plan, sessions, slackTeam }: { plan: PlanState; sessions: readonly Session[]; slackTeam: string }) {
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
      {(!p || stale) && (plan.tags ?? []).length > 0 && (
        <p className="muted small">
          ★ {plan.tags.length} thing{plan.tags.length === 1 ? '' : 's'} tagged for today: the plan will include {plan.tags.length === 1 ? 'it' : 'them'}.
        </p>
      )}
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
                    <PlanRow key={e.source.ref} e={e} slackTeam={slackTeam} mark={p.marks?.[e.source.ref] ?? null} sessions={sessions} onError={setError} />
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

function PlanRow({ e, slackTeam, mark, sessions, onError }: { e: PlanEntry; slackTeam: string; mark: PlanMark | null; sessions: readonly Session[]; onError: (m: string) => void }) {
  const s = e.source;
  const [busy, setBusy] = useState(false);
  const session = s.kind === 'session' ? sessions.find((x) => x.id === s.id) : undefined;
  const reviewChat = s.kind === 'review' ? sessions.find((x) => x.pr?.url === s.url) : undefined;
  // The kind strip goes to the thing itself: a task or session in Workbench, anything else where it lives.
  const inside = (s.kind === 'task' && s.id !== null) || session !== undefined;
  const outside = s.kind === 'task' || s.kind === 'session' ? null : s.url;
  const goLabel = { task: 'Open the task', session: `Open the ${session?.kind === 'chat' ? 'chat' : 'session'}`, review: 'Open the pull request', jira: 'Open in Jira', slack: 'Open in Slack', meeting: 'Join the meeting' }[s.kind];
  const open = () => {
    if (s.kind === 'task' && s.id) go({ kind: 'tab', tab: 'tasks', focus: s.id });
    else if (session) go({ kind: 'tab', tab: session.kind === 'chat' ? 'assistant' : 'agents', focus: session.id });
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
  // Any card folds and opens from its header. Unmarked ones start open, marked ones folded; marking or
  // clearing goes back to that. Pressing the mark it has clears it.
  const [folded, setFolded] = useState<boolean | null>(null);
  const setMark = (m: PlanMark) => {
    setFolded(null);
    return api.markPlan(s.ref, mark === m ? null : m).catch((err: Error) => onError(err.message));
  };
  const collapsed = folded ?? mark !== null;
  const strip = (
    <>
      <KindIcon kind={s.kind} />
      <span className="plan-kind-label">{KIND_LABEL[s.kind]}</span>
    </>
  );
  return (
    <li className={`plan-row kind-${s.kind}${mark ? ` ${mark}` : ''}${collapsed ? ' collapsed' : ''}`}>
      {inside ? (
        <button type="button" className="plan-kind go" title={goLabel} aria-label={goLabel} onClick={open}>
          {strip}
        </button>
      ) : outside && s.kind === 'slack' ? (
        <SlackLink className="plan-kind go" permalink={outside} teamId={slackTeam} title={goLabel}>
          {strip}
        </SlackLink>
      ) : outside ? (
        <a className="plan-kind go" href={outside} target="_blank" rel="noreferrer" title={goLabel} aria-label={goLabel}>
          {strip}
        </a>
      ) : (
        <div className="plan-kind" title={KIND_LABEL[s.kind]}>
          {strip}
        </div>
      )}
      <div className="plan-main">
        <div className="plan-row-head">
          {e.score && <ScoreBadge score={e.score} />}
          <button type="button" className="plan-row-title plan-toggle" aria-expanded={!collapsed} onClick={() => setFolded(!collapsed)}>
            <span className="plan-caret" aria-hidden="true">
              <span className={`chevron${collapsed ? '' : ' open'}`} />
            </span>{' '}
            <strong>{s.title}</strong>
            {e.tagged && (
              <span className="plan-tagged small" title="You tagged it for today">
                {' '}★{e.tagged !== localDay(new Date()) ? ` carried over from ${e.tagged}` : ''}
              </span>
            )}
          </button>
          <div className="row-actions plan-marks">
            <button type="button" className={`btn small mark-btn${mark === 'done' ? ' on' : ''}`} aria-pressed={mark === 'done'} aria-label="Done" title={mark === 'done' ? 'Done (press to clear)' : 'Done'} onClick={() => void setMark('done')}>
              ✓
            </button>
            <button type="button" className={`btn small mark-btn${mark === 'ignored' ? ' on' : ''}`} aria-pressed={mark === 'ignored'} aria-label="Ignore" title={mark === 'ignored' ? 'Ignored (press to clear)' : 'Ignore'} onClick={() => void setMark('ignored')}>
              ✕
            </button>
          </div>
        </div>
        <div className="plan-row-body">
          <div>
            {s.quote && <blockquote className="plan-quote small">{s.quote}</blockquote>}
            {e.action && <p className="small">{e.action}</p>}
            <p className="muted small">{e.added ? 'You tagged it for today. Plan again to have Claude write up a next step.' : e.why}</p>
          </div>
          <div className="row-actions">
            {e.tagged && <TodayButton refId={s.ref} onError={onError} />}
            {reviewChat && (
              <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: reviewChat.id })}>
                Open chat
              </button>
            )}
            {s.kind === 'review' && !reviewChat && s.url && (
              <button type="button" className="btn small" disabled={busy} onClick={() => void chat()}>
                {busy ? 'Starting…' : 'Review in chat'}
              </button>
            )}
            {s.kind === 'session' && s.url && (
              <a className="btn small" href={s.url} target="_blank" rel="noreferrer">
                Open PR
              </a>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

/** A plain symbol for each kind (not the services' logos), drawn in the kind's colour. */
function KindIcon({ kind }: { kind: PlanSource['kind'] }) {
  const paths: Record<PlanSource['kind'], ReactNode> = {
    // A speech bubble.
    slack: <path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M7 9.5h10 M7 12.5h6" />,
    // A ticket with a notch either side.
    jira: <path d="M3 7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v3a2 2 0 0 0 0 4v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a2 2 0 0 0 0-4z M14 6v12" />,
    // A ticked box.
    task: <path d="M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M8 12l3 3 5-6" />,
    // A calendar page.
    meeting: <path d="M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z M4 10h16 M8 3v4 M16 3v4 M8 14h3" />,
    // A terminal prompt.
    session: <path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M7 10l3 2-3 2 M12 15h5" />,
    // A branch merging back.
    review: <path d="M6 4v16 M6 4a2 2 0 1 0 0 .01 M6 20a2 2 0 1 0 0 .01 M18 20a2 2 0 1 0 0 .01 M18 18V11a4 4 0 0 0-4-4H9" />,
  };
  return (
    <svg className="plan-kind-icon" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[kind]}
    </svg>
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
