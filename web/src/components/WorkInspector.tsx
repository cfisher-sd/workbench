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
import { EnvCard, hasBranch, useEnvironments } from '../views/EnvironmentsView.tsx';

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
            ; the agent starts from what the {thread.kind} knows.
          </p>
        )}
      </section>

      {stage && <TicketPrs ticketKey={key} stage={stage} status={ticket!.status} />}

      <Clarifications ticketKey={key} />

      <section className="inspect-section">
        <h3>Note for agent</h3>
        <DescriptionField key={item.id} item={item} onError={onError} rows={3} bare placeholder="Anything the agent should know beyond the ticket and the thread" />
      </section>

      {session && (
        <section className="inspect-section">
          <h3>Agent</h3>
          <p className="small">
            Branch <code>{session.branch}</code>
            {session.inPlace && <> · works directly in <strong>{repos.find((x) => x.id === session.repoId)?.name ?? session.worktree}</strong></>}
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
          <TestLocally session={session} repos={repos} onError={onError} />
          {!session.inPlace && <MoveIn session={session} repos={repos} onError={onError} />}
        </section>
      )}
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
      <p className="muted small">Questions the agent had to ask about what {ticketKey} wants. Each turn’s go to the ticket as one comment.</p>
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
                <span className="warn-text">Goes to the ticket when the agent’s turn ends</span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Moving the agent out of its worktree to work directly in a checkout of yours (one with a Unity project),
 * so it can check its work in the Unity Editor you have open there. Asks first: it needs Claude closed
 * and the worktree committed, takes the worktree away, and stashes the checkout's own changes.
 */
function MoveIn({ session, repos, onError }: { session: Session; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  const places = repos.filter((r) => r.unityProject && r.path !== session.worktree);
  const [asking, setAsking] = useState<Repo | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (places.length === 0) return null;
  return (
    <div className="move-in">
      <p className="muted small">
        Work directly in a checkout instead, to check things in its Unity Editor:{' '}
        {places.map((r, i) => (
          <span key={r.id}>
            {i > 0 && ', '}
            <button type="button" className="link-btn inline" disabled={session.terminal} title={session.terminal ? 'Close Claude first' : `Move it into ${r.path}`} onClick={() => setAsking(r)}>
              {r.name}
            </button>
          </span>
        ))}
        {session.terminal && ' (close Claude first)'}
      </p>
      {done && <p className="small test-done">{done}</p>}
      {asking && (
        <ConfirmDialog
          title={`Move it into ${asking.name}?`}
          yes={`Move into ${asking.name}`}
          close={() => setAsking(null)}
          confirm={async () => {
            onError(null);
            try {
              const r = await api.moveIn(session.id, asking.id);
              setDone(`It works in ${asking.name} now, on ${session.branch} (${asking.name} was on ${r.previous}${r.stashed ? `; its changes are stashed as “${r.stashed}”` : ''}). Resume to carry on.`);
            } catch (err) {
              onError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <p>
            It stops using its worktree and works on <code>{session.branch}</code> directly in {asking.path}, where it can check its work in the Unity Editor you have open there. Its
            conversation comes along; Resume carries on.
          </p>
          <ul className="small">
            <li>Its worktree must have no uncommitted changes (ask it to commit first). The worktree goes; the branch stays.</li>
            <li>{asking.name}’s own changes are stashed, and it’s switched to the branch.</li>
            <li>While it works there, don’t switch {asking.name}’s branch yourself.</li>
          </ul>
        </ConfirmDialog>
      )}
    </div>
  );
}

type TestResult = Exclude<Awaited<ReturnType<typeof api.testSession>>, { uncommitted: number }>;

/**
 * Trying its agent's work: **Test in <checkout>** for each checkout with a Unity project puts the branch
 * there (stashing that checkout's changes first) and opens Unity (and the server solution in Rider). Its
 * worktree's uncommitted changes don't come along, so it asks first. The environment you tested in then
 * shows here, compact as on the Environments tab (what it's on, its server and Unity, with their
 * buttons), until you close it; which one is kept per agent.
 */
function TestLocally({ session, repos, onError }: { session: Session; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  const targets = repos.filter((r) => r.unityProject && r.path !== session.worktree);
  const remember = `workbench.testEnv.${session.id}`;
  // The environment you tested in; '' once you've closed it; null: never chosen, so the one that has its
  // branch checked out (you tested there before, say) shows by itself.
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(remember));
  const { envs, error, act, refresh } = useEnvironments();
  // One working in a checkout shows that checkout's, unless you picked another.
  const testing = chosen !== null ? chosen || null : session.inPlace ? session.repoId : (envs?.find((e) => targets.some((t) => t.id === e.id) && hasBranch(e, session.branch))?.id ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ repo: Repo; uncommitted: number } | null>(null);
  const [done, setDone] = useState<TestResult | null>(null);
  if (targets.length === 0) return <p className="muted small">To test it in Unity, set a checkout’s Unity project in Settings → Agents.</p>;
  const show = (id: string) => {
    localStorage.setItem(remember, id);
    setChosen(id);
  };
  const go = async (repo: Repo, force: boolean) => {
    setBusy(repo.id);
    setDone(null);
    onError(null);
    try {
      const r = await api.testSession(session.id, repo.id, force);
      if ('uncommitted' in r) setAsk({ repo, uncommitted: r.uncommitted });
      else {
        setDone(r);
        show(repo.id);
        void refresh();
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const env = envs?.find((e) => e.id === testing) ?? null;
  return (
    <div className="test-locally">
      <div className="test-buttons">
        {targets.map((r) => (
          <button key={r.id} type="button" className="btn small" disabled={busy !== null} onClick={() => void go(r, false)} title={`Check out ${session.branch} in ${r.path} and open Unity${r.serverProject ? ` and ${r.serverProject}` : ''}`}>
            {busy === r.id ? `Opening in ${r.name}…` : `Test in ${r.name}`}
          </button>
        ))}
      </div>
      {done && (
        <p className="small test-done">
          {done.target} is on {done.detached ? <>its commit (detached, since {done.target} hosts the worktree)</> : <code>{done.branch}</code>}; it was on <code>{done.previous}</code>.
          {done.stashed && <> Its changes are stashed as “{done.stashed}”.</>}{' '}
          {done.unity ? (done.unity.already ? 'Unity was already open on it: switch to it and it picks up the change.' : `Opening Unity ${done.unity.version}.`) : <span className="error-text">Unity didn’t open: {done.unityError}</span>}
          {done.server && (done.server.app ? <> Opening <code>{done.server.file}</code> in {done.server.app}.</> : <span className="error-text"> {done.server.file} didn’t open: {done.server.error}</span>)}
        </p>
      )}
      {testing && (
        <div className="ticket-env">
          {error && <p className="error small">{error}</p>}
          {env && envs ? (
            <EnvCard
              env={env}
              all={envs}
              act={act}
              compact
              branch={session.branch}
              close={() => {
                show('');
                setDone(null);
              }}
            />
          ) : envs !== null ? null : (
            <p className="muted small">Looking at {repos.find((r) => r.id === testing)?.name ?? testing}…</p>
          )}
        </div>
      )}
      {ask && (
        <ConfirmDialog title="Test without its uncommitted changes?" yes="Test anyway" close={() => setAsk(null)} confirm={() => void go(ask.repo, true)}>
          <p>
            Its worktree has {ask.uncommitted} uncommitted change{ask.uncommitted === 1 ? '' : 's'}, which won’t come along: only what’s committed on <code>{session.branch}</code> does. Ask
            the agent to commit first, or test what’s there.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
