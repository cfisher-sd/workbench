import { useEffect, useState } from 'react';
import type { PullRequest, Repo, Session } from '../../../shared/agents.ts';
import { ticketStage } from '../../../shared/work.ts';
import { api, CLARIFICATIONS_EVENT } from '../api.ts';
import type { Clarification } from '../../../shared/ticketNotes.ts';
import { ConfirmDialog } from './ItemDialogs.tsx';
import type { Item } from '../../../shared/items.ts';
import { useTicket } from '../jiraContext.ts';
import { showItem } from '../route.ts';
import { DescriptionField } from './ItemDetail.tsx';
import { keyOf } from './WorkList.tsx';
import { EnvCard, useEnvironments } from '../views/EnvironmentsView.tsx';

/**
 * A work item in the inspector: its Jira ticket (summary, status, assignee, opening Jira), its pull
 * requests once the ticket is in review or QA, what its agent had to ask about it, notes for its agent, and what its agent made (branch, PR).
 * Its agent is the panel beside it.
 */
export function WorkInspector({ item, thread, session, repos, onError }: { item: Item; thread: Item | null; session: Session | null; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  const key = keyOf(item);
  const ticket = useTicket(key);
  const link = item.links.find((l) => l.type === 'jira');
  const url = ticket?.url ?? (link?.type === 'jira' ? link.url : null);
  const stage = ticket && !ticket.missing ? ticketStage(ticket) : null;
  return (
    <div className="inspect work-inspect">
      <section className="inspect-section work-ticket">
        <h3>Ticket</h3>
        <p className="work-summary">{ticket && !ticket.missing ? ticket.summary : item.title}</p>
        <p className="artifact-where">
          {url ? (
            <a href={url} target="_blank" rel="noreferrer noopener">
              {key}
            </a>
          ) : (
            key
          )}
          {ticket && (ticket.missing ? ' · Jira can’t find it, or you can’t see it' : ` · ${ticket.issueType} · ${ticket.status} · ${ticket.assignee ?? 'unassigned'}`)}
        </p>
        {thread && (
          <p className="muted small">
            One of the tickets of{' '}
            <button type="button" className="link-btn inline" onClick={() => showItem(thread.id)}>
              {thread.title}
            </button>
            ; its agent starts from what the {thread.kind} knows.
          </p>
        )}
      </section>

      {stage && <TicketPrs ticketKey={key} stage={stage} status={ticket!.status} />}

      <Clarifications ticketKey={key} />

      <section className="inspect-section">
        <h3>Notes for its agent</h3>
        <DescriptionField key={item.id} item={item} onError={onError} rows={3} bare placeholder="Anything its agent should know beyond the ticket and the thread" />
      </section>

      {session && (
        <section className="inspect-section">
          <h3>Its agent</h3>
          <p className="small">
            Branch <code>{session.branch}</code>
          </p>
          {session.pr ? (
            <p className="small">
              <a href={session.pr.url} target="_blank" rel="noreferrer noopener">
                PR #{session.pr.number}: {session.pr.title}
              </a>{' '}
              <span className="muted">({session.pr.draft ? 'draft' : session.pr.state.toLowerCase()})</span>
            </p>
          ) : (
            <p className="muted small">No pull request yet.</p>
          )}
        </section>
      )}

      <TicketEnvironments session={session} repos={repos} onError={onError} />
    </div>
  );
}

const PR_STATE: Record<PullRequest['state'], string> = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };

/**
 * A ticket's pull requests, shown while it's in review or QA: found on GitHub by its key in their title or
 * branch (and its agent's own), open ones first.
 */
function TicketPrs({ ticketKey, stage, status }: { ticketKey: string; stage: 'review' | 'qa'; status: string }) {
  const [found, setFound] = useState<{ prs: PullRequest[]; error: string | null } | null>(null);
  const [looking, setLooking] = useState(false);
  const look = (fresh: boolean) => {
    setLooking(true);
    api
      .ticketPrs(ticketKey, fresh)
      .then(setFound, (err: unknown) => setFound({ prs: [], error: err instanceof Error ? err.message : String(err) }))
      .finally(() => setLooking(false));
  };
  useEffect(() => look(false), [ticketKey]);
  return (
    <section className={`inspect-section ticket-prs stage-${stage}`} aria-label="Pull requests">
      <h3>
        {stage === 'qa' ? 'Ready for QA' : 'In review'}
        <button type="button" className="link-btn ticket-prs-refresh" disabled={looking} onClick={() => look(true)} title="Ask GitHub again">
          {looking ? 'Looking…' : 'Refresh'}
        </button>
      </h3>
      {stage === 'qa' && <p className="muted small">It’s {status}: its pull request is in; QA tests it next.</p>}
      {found === null ? (
        <p className="muted small">Looking for its pull request on GitHub…</p>
      ) : found.prs.length === 0 ? (
        <p className="muted small">{found.error ? <span className="error-text">GitHub: {found.error}</span> : `No pull request on GitHub names ${ticketKey} in its title or branch.`}</p>
      ) : (
        <ul className="ticket-pr-list">
          {found.prs.map((pr) => (
            <li key={pr.url}>
              <a className="ticket-pr" href={pr.url} target="_blank" rel="noreferrer noopener">
                <span className="ticket-pr-num">#{pr.number}</span>
                <span className="ticket-pr-title">{pr.title || pr.url}</span>
                <span className={`pr-state pr-${pr.draft && pr.state === 'OPEN' ? 'draft' : PR_STATE[pr.state]}`}>{pr.draft && pr.state === 'OPEN' ? 'draft' : PR_STATE[pr.state]}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * What its agent had to ask about what the ticket wants, and your answers: each turn's go to the ticket
 * as one comment when the turn ends. Shown only once there are some.
 */
function Clarifications({ ticketKey }: { ticketKey: string }) {
  const [rows, setRows] = useState<Clarification[]>([]);
  useEffect(() => {
    const load = () => void api.clarifications(ticketKey).then(setRows, () => undefined);
    load();
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === ticketKey) load();
    };
    window.addEventListener(CLARIFICATIONS_EVENT, on);
    return () => window.removeEventListener(CLARIFICATIONS_EVENT, on);
  }, [ticketKey]);
  if (rows.length === 0) return null;
  return (
    <section className="inspect-section clarifications" aria-label="Clarifications">
      <h3>Clarifications</h3>
      <p className="muted small">Questions its agent had to ask about what {ticketKey} wants. Each turn’s go to the ticket as one comment.</p>
      <ul className="clarification-list">
        {rows.map((c) => (
          <li key={c.id}>
            <p className="clarification-q">{c.question}</p>
            <p className="clarification-a">{c.answer}</p>
            <p className="small">
              {c.postedAt ? (
                <span className="muted">On the ticket</span>
              ) : c.error ? (
                <span className="error-text">Not posted yet: {c.error} (tried again when its turn ends)</span>
              ) : (
                <span className="warn-text">Goes to the ticket when its agent’s turn ends</span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

type TestResult = Exclude<Awaited<ReturnType<typeof api.testSession>>, { uncommitted: number }>;

/**
 * Your environments (cube, cube2), as on the Environments tab but compact: what each is on, its server and
 * Unity, with their buttons. With its agent's branch, each with a Unity project also has **Test in**: it
 * puts the branch there (stashing that checkout's changes first) and opens Unity (and the server solution
 * in Rider). Its worktree's uncommitted changes don't come along, so it asks first.
 */
function TicketEnvironments({ session, repos, onError }: { session: Session | null; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  const { envs, error, act, refresh } = useEnvironments();
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ repo: Repo; uncommitted: number } | null>(null);
  const [done, setDone] = useState<TestResult | null>(null);
  const shown = (envs ?? []).filter((e) => e.path !== session?.worktree);
  if (envs !== null && shown.length === 0) return null;
  const go = async (repo: Repo, force: boolean) => {
    if (!session) return;
    setBusy(repo.id);
    setDone(null);
    onError(null);
    try {
      const r = await api.testSession(session.id, repo.id, force);
      if ('uncommitted' in r) setAsk({ repo, uncommitted: r.uncommitted });
      else setDone(r);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      void refresh();
    }
  };
  const testButton = (envId: string) => {
    const r = repos.find((x) => x.id === envId);
    if (!session || !r?.unityProject) return null;
    return (
      <div className="env-actions">
        <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => void go(r, false)} title={`Check out ${session.branch} in ${r.path} and open Unity${r.serverProject ? ` and ${r.serverProject}` : ''}`}>
          {busy === r.id ? `Opening in ${r.name}…` : `Test in ${r.name}`}
        </button>
      </div>
    );
  };
  return (
    <section className="inspect-section ticket-envs" aria-label="Environments">
      <h3>Environments</h3>
      {error && <p className="error small">{error}</p>}
      {envs === null ? (
        <p className="muted small">Looking…</p>
      ) : (
        <div className="ticket-env-cards">
          {shown.map((e) => (
            <EnvCard key={e.id} env={e} all={envs} act={act} compact branch={session?.branch} extra={testButton(e.id)} />
          ))}
        </div>
      )}
      {!session && <p className="muted small">Start its agent to test its branch here.</p>}
      {done && (
        <p className="small test-done">
          {done.target} is on {done.detached ? <>its commit (detached, since {done.target} hosts the worktree)</> : <code>{done.branch}</code>}; it was on <code>{done.previous}</code>.
          {done.stashed && <> Its changes are stashed as “{done.stashed}”.</>}{' '}
          {done.unity ? (done.unity.already ? 'Unity was already open on it: switch to it and it picks up the change.' : `Opening Unity ${done.unity.version}.`) : <span className="error-text">Unity didn’t open: {done.unityError}</span>}
          {done.server && (done.server.app ? <> Opening <code>{done.server.file}</code> in {done.server.app}.</> : <span className="error-text"> {done.server.file} didn’t open: {done.server.error}</span>)}
        </p>
      )}
      {ask && session && (
        <ConfirmDialog title="Test without its uncommitted changes?" yes="Test anyway" close={() => setAsk(null)} confirm={() => void go(ask.repo, true)}>
          <p>
            Its worktree has {ask.uncommitted} uncommitted change{ask.uncommitted === 1 ? '' : 's'}, which won’t come along: only what’s committed on <code>{session.branch}</code> does. Ask
            its agent to commit first, or test what’s there.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
