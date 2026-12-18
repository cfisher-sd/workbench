import { TicketType } from './TicketType.tsx';
import { useEffect, useState } from 'react';
import type { PullRequest, Repo, Session } from '../../../shared/agents.ts';
import { ticketStage } from '../../../shared/work.ts';
import { api, CLARIFICATIONS_EVENT } from '../api.ts';
import { reportTo } from '../useAction.ts';
import type { Clarification } from '../../../shared/ticketNotes.ts';
import { ConfirmDialog } from './ItemDialogs.tsx';
import { isDraft, type Item } from '../../../shared/items.ts';
import { CreateTicket } from './CreateTicket.tsx';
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
/** A work item of a project that tracks its own: its title, and where it stands, as you set it. */
function OwnWork({ item, thread, onError }: { item: Item; thread: Item | null; onError: (m: string | null) => void }) {
  const at = item.status !== 'open' ? 'done' : item.stage === 'doing' || item.stage === 'blocked' ? 'doing' : item.stage === 'ready' ? 'ready' : 'todo';
  const set = (to: 'todo' | 'ready' | 'doing' | 'done') => void reportTo(onError)(api.updateItem(item.id, to === 'done' ? { status: 'done' } : { status: 'open', stage: to }));
  return (
    <section className="inspect-section work-ticket">
      <h3>Work item</h3>
      <p className="work-summary">{item.title}</p>
      <div className="own-stage" role="group" aria-label="Where it stands">
        {(['todo', 'ready', 'doing', 'done'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className={`btn small${at === s ? ' primary' : ''}`}
            aria-pressed={at === s}
            title={s === 'ready' ? 'Its brief is set: the work queue may start its agent' : undefined}
            onClick={() => set(s)}
          >
            {s === 'todo' ? 'To do' : s === 'ready' ? 'Ready to go' : s === 'doing' ? 'In progress' : 'Done'}
          </button>
        ))}
      </div>
      {thread && (
        <p className="muted small">
          One of the work items of{' '}
          <button type="button" className="link-btn inline" onClick={() => showItem(thread.id)}>
            {thread.title}
          </button>
          ; the agent starts from what the {thread.kind} knows. Done frees its checkout once its Claude is closed.
        </p>
      )}
    </section>
  );
}

/** A work item drafted before its Jira ticket (by its thread's chat, say): its brief, and Create ticket. */
function DraftWork({ item, thread }: { item: Item; thread: Item | null }) {
  const [creating, setCreating] = useState(false);
  return (
    <section className="inspect-section work-ticket">
      <h3>Draft work item</h3>
      <p className="work-summary">{item.title}</p>
      <p className="muted small">
        No Jira ticket yet: its project’s work items are tickets. Create it when the brief below is right; it can be marked ready to go once it has one.
        {thread && (
          <>
            {' '}One of the work items of{' '}
            <button type="button" className="link-btn inline" onClick={() => showItem(thread.id)}>
              {thread.title}
            </button>
            .
          </>
        )}
      </p>
      {item.status === 'open' &&
        (creating ? (
          <CreateTicket item={item} onCancel={() => setCreating(false)} onDone={() => setCreating(false)} />
        ) : (
          <button type="button" className="btn small primary" title="Make its Jira ticket from its title and brief, and link it" onClick={() => setCreating(true)}>
            Create ticket
          </button>
        ))}
    </section>
  );
}

/** Ready to go, for a work item with a Jira ticket: Jira says where it stands, you say whether it's set up. */
function ReadyToggle({ item, started, onError }: { item: Item; started: boolean; onError: (m: string | null) => void }) {
  if (item.status !== 'open' || started) return null;
  const ready = item.stage === 'ready';
  return (
    <p className="small ready-toggle">
      <label title="Its ticket and brief are set: the work queue may start its agent">
        <input type="checkbox" checked={ready} onChange={() => void reportTo(onError)(api.updateItem(item.id, { stage: ready ? 'todo' : 'ready' }))} /> Ready to go
      </label>
    </p>
  );
}

/** `inline`: shown in its thread's Work (its only work item) rather than on its own in the inspector. */
export function WorkInspector({ item, items, thread, session, repos, onError, inline = false }: { item: Item; items: readonly Item[]; thread: Item | null; session: Session | null; repos: readonly Repo[]; onError: (m: string | null) => void; inline?: boolean }) {
  const key = keyOf(item);
  const ticket = useTicket(key);
  const link = item.links.find((l) => l.type === 'jira');
  const url = ticket?.url ?? (link?.type === 'jira' ? link.url : null);
  const stage = ticket && !ticket.missing ? ticketStage(ticket) : null;
  return (
    <div className={inline ? 'work-inspect work-inline' : 'inspect work-inspect'}>
      {!link && isDraft(items, item) ? (
        <DraftWork item={item} thread={thread} />
      ) : !link ? (
        <OwnWork item={item} thread={thread} onError={onError} />
      ) : (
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
          {ticket &&
            (ticket.missing ? (
              ' · Jira can’t find it, or you can’t see it'
            ) : (
              <>
                {' '}
                <TicketType type={ticket.issueType} /> {ticket.status} · {ticket.assignee ?? 'unassigned'}
              </>
            ))}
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
        <ReadyToggle item={item} started={session !== null} onError={onError} />
      </section>
      )}

      {stage && <TicketPrs ticketKey={key} stage={stage} status={ticket!.status} />}

      {link && <Clarifications ticketKey={key} />}

      <section className="inspect-section">
        <h3>{item.workItem ? 'Brief for its agent' : 'Note for agent'}</h3>
        <DescriptionField key={item.id} item={item} onError={onError} rows={item.workItem ? 8 : 3} bare placeholder={link ? 'Anything the agent should know beyond the ticket and the thread' : 'What its agent is to do, and how you’ll know it’s done'} />
      </section>

      {session && (
        <section className="inspect-section">
          <h3>Agent</h3>
          <p className="small">
            Branch <code>{session.branch}</code>
            {session.inPlace && (
              <>
                {' '}
                · works directly in <strong>{repos.find((x) => x.id === session.repoId)?.name ?? session.worktree}</strong> <ParkLink session={session} onError={onError} />
              </>
            )}
            {session.parked && <> · parked: no folder until it’s resumed</>}
          </p>
          {/* In a checkout that keeps its branch (main), the agent commits and pushes as the repo says: no PR. */}
          {repos.find((x) => x.id === session.repoId)?.agentBranch !== 'current' && <Ship session={session} onError={onError} />}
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
          <MoveTo session={session} repos={repos} onError={onError} />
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
 * Frees the checkout the agent works in, for another ticket's agent: it keeps its branch, commits, PR and
 * conversation, and gets a worktree when it's resumed. Asks first; closes its Claude if it's open.
 */
function ParkLink({ session, onError }: { session: Session; onError: (m: string | null) => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="link-btn inline" onClick={() => setAsking(true)} title="Free the checkout for another agent">
        park it
      </button>
      {asking && (
        <ConfirmDialog
          title="Park the agent?"
          yes="Park it"
          close={() => setAsking(false)}
          confirm={async () => {
            onError(null);
            try {
              await api.park(session.id, true);
            } catch (err) {
              onError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <p>It stops working in the checkout, which is left as it is and free for another agent.</p>
          <ul className="small">
            {session.terminal && <li>Its Claude is closed. The conversation is saved.</li>}
            <li>It keeps its branch, commits{session.pr ? ` and PR #${session.pr.number}` : ''}. Resume it and it gets a worktree of its own, or move it back.</li>
            <li>Its work there must be committed first.</li>
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}

type Shipped = Awaited<ReturnType<typeof api.ship>>;

/**
 * **Push & open PR**: pushes the agent's branch and opens its pull request (titled and described from the
 * ticket and its commits, as the Changes panel drafts it), then does Jira's part: the PR goes into the
 * ticket's description, and the ticket moves to review unless it's there or further along. With a PR
 * already open, **Push** sends new commits. Asks first: it reaches GitHub and Jira.
 */
function Ship({ session, onError }: { session: Session; onError: (m: string | null) => void }) {
  const open = session.pr?.state === 'OPEN';
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Shipped | null>(null);
  if (session.pr?.state === 'MERGED') return null;
  const t = session.ticket;
  return (
    <div className="ship">
      <button type="button" className="btn small primary" disabled={busy} onClick={() => setAsking(true)}>
        {busy ? (open ? 'Pushing…' : 'Opening…') : open ? 'Push' : 'Push & open PR'}
      </button>
      {done && (
        <p className="small test-done">
          {done.opened ? <>Pull request #{done.session.pr?.number} is open.</> : 'Pushed.'}
          {t && done.description && (
            <>
              {' '}
              {done.description === 'off' ? (
                'Jira isn’t set up, so the ticket wasn’t touched.'
              ) : typeof done.description === 'object' ? (
                <span className="error-text">It isn’t in {t}’s description: {done.description.error}</span>
              ) : (
                <>It’s in {t}’s description.</>
              )}
            </>
          )}
          {t && done.moved && (
            <>
              {' '}
              {'to' in done.moved ? (
                <>
                  {t} moved to <strong>{done.moved.to}</strong>.
                </>
              ) : 'stayed' in done.moved ? (
                <>
                  {t} stays in {done.moved.stayed}.
                </>
              ) : (
                <span className="error-text">{t} didn’t move: {done.moved.error}</span>
              )}
            </>
          )}
        </p>
      )}
      {asking && (
        <ConfirmDialog
          title={open ? `Push ${session.branch}?` : 'Push and open a pull request?'}
          yes={open ? 'Push' : 'Push & open PR'}
          close={() => setAsking(false)}
          confirm={async () => {
            setBusy(true);
            setDone(null);
            onError(null);
            try {
              setDone(await api.ship(session.id, draft));
            } catch (err) {
              onError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          {open ? (
            <p>
              Pushes what’s committed on <code>{session.branch}</code> to pull request #{session.pr?.number}.
            </p>
          ) : (
            <>
              <p>
                Pushes <code>{session.branch}</code> and opens its pull request, titled from {t ?? 'the work item'} and described with its commits. Only what’s committed goes.
              </p>
              {t && (
                <ul className="small">
                  <li>The PR goes at the top of {t}’s description.</li>
                  <li>{t} moves to Ready For Review in Jira, unless it’s already in review or further along.</li>
                </ul>
              )}
              <label className="small">
                <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Open it as a draft
              </label>
            </>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

type Moved = Awaited<ReturnType<typeof api.moveIn>>;

/**
 * **Move to <checkout>**, one per Unity checkout of its project, while the agent works in a
 * worktree: it moves there to work on its branch directly in that checkout (the worktree goes, the
 * checkout's own changes are stashed, the conversation comes along), and Unity (and the server solution)
 * open on it. Asks first; needs Claude closed and the worktree committed. The checkout's environment then
 * shows here, compact as on the Environments tab, until you hide it (only the card: nothing stops); which one is kept per agent.
 */
function MoveTo({ session, repos, onError }: { session: Session; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  // Its own project's Unity checkouts.
  const projectId = repos.find((r) => r.id === session.repoId)?.projectId;
  const targets = session.inPlace || session.pr?.state === 'MERGED' ? [] : repos.filter((r) => r.kind === 'unity' && r.unityProject && r.projectId === projectId && r.path !== session.worktree);
  const remember = `workbench.testEnv.${session.id}`;
  // The environment shown; '' once you've closed it; null: never chosen, so the checkout it works in, or one
  // that has its branch checked out, shows by itself.
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(remember));
  const { envs, error, act, refresh } = useEnvironments();
  // Where it shows by itself: the checkout it works in, or one that has its branch out.
  const own = session.inPlace ? session.repoId : (envs?.find((e) => repos.some((r) => r.id === e.id && r.unityProject) && hasBranch(e, session.branch))?.id ?? null);
  const showing = chosen !== null ? chosen || null : own;
  const [asking, setAsking] = useState<Repo | null>(null);
  const [done, setDone] = useState<Moved | null>(null);
  const show = (id: string) => {
    localStorage.setItem(remember, id);
    setChosen(id);
  };
  const env = envs?.find((e) => e.id === showing) ?? null;
  return (
    <div className="test-locally">
      {targets.length > 0 && (
        <div className="test-buttons">
          {targets.map((r) => (
            <button key={r.id} type="button" className="btn small" disabled={session.terminal} onClick={() => setAsking(r)} title={session.terminal ? 'Close Claude first' : `Work on ${session.branch} directly in ${r.path}, and open Unity${r.serverProject ? ` and ${r.serverProject}` : ''}`}>
              Move to {r.name}
            </button>
          ))}
          {session.terminal && <span className="muted small">Close Claude first</span>}
        </div>
      )}
      {done && (
        <p className="small test-done">
          It works in {done.target} now, on <code>{session.branch}</code>; {done.target} was on <code>{done.previous}</code>.
          {done.stashed && <> Its changes are stashed as “{done.stashed}”.</>}{' '}
          {done.unity ? (done.unity.already ? 'Unity was already open on it: switch to it and refresh (Ctrl+R) to pick up the change.' : `Opening Unity ${done.unity.version}.`) : <span className="error-text">Unity didn’t open: {done.unityError}</span>}
          {done.server && (done.server.app ? <> Opening <code>{done.server.file}</code> in {done.server.app}.</> : <span className="error-text"> {done.server.file} didn’t open: {done.server.error}</span>)} Resume to carry on.
        </p>
      )}
      {!showing && own && (
        <p className="small">
          <button type="button" className="link-btn inline" onClick={() => show(own)}>
            Show {repos.find((r) => r.id === own)?.name ?? own}’s environment
          </button>
        </p>
      )}
      {showing && (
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
            <p className="muted small">Looking at {repos.find((r) => r.id === showing)?.name ?? showing}…</p>
          )}
        </div>
      )}
      {asking && (
        <ConfirmDialog
          title={`Move it to ${asking.name}?`}
          yes={`Move to ${asking.name}`}
          close={() => setAsking(null)}
          confirm={async () => {
            onError(null);
            setDone(null);
            try {
              const r = await api.moveIn(session.id, asking.id);
              setDone(r);
              show(asking.id);
              void refresh();
            } catch (err) {
              onError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <p>
            It stops using its worktree and works on <code>{session.branch}</code> directly in {asking.path}, and Unity opens there so you can check its work. Its conversation comes along;
            Resume carries on.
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
