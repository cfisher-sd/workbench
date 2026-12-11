import { useState } from 'react';
import type { Repo, Session } from '../../../shared/agents.ts';
import { api } from '../api.ts';
import { ConfirmDialog } from './ItemDialogs.tsx';
import type { Item } from '../../../shared/items.ts';
import { useTicket } from '../jiraContext.ts';
import { showItem } from '../route.ts';
import { DescriptionField } from './ItemDetail.tsx';
import { keyOf } from './WorkList.tsx';

/**
 * A work item in the inspector: its Jira ticket (summary, status, assignee, opening Jira), notes for its
 * agent, and what its agent made (branch, PR). Its agent is the panel beside it.
 */
export function WorkInspector({ item, thread, session, repos, onError }: { item: Item; thread: Item | null; session: Session | null; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  const key = keyOf(item);
  const ticket = useTicket(key);
  const link = item.links.find((l) => l.type === 'jira');
  const url = ticket?.url ?? (link?.type === 'jira' ? link.url : null);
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
          <TestLocally session={session} repos={repos} onError={onError} />
        </section>
      )}
    </div>
  );
}

type TestResult = Exclude<Awaited<ReturnType<typeof api.testSession>>, { uncommitted: number }>;

/**
 * One button per checkout with a Unity project: puts the agent's branch there (stashing that checkout's
 * changes first) and opens Unity on it. Its worktree's uncommitted changes don't come along, so it asks first.
 */
function TestLocally({ session, repos, onError }: { session: Session; repos: readonly Repo[]; onError: (m: string | null) => void }) {
  const targets = repos.filter((r) => r.unityProject && r.path !== session.worktree);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ repo: Repo; uncommitted: number } | null>(null);
  const [done, setDone] = useState<TestResult | null>(null);
  if (targets.length === 0) return <p className="muted small">To test it in Unity, set a checkout’s Unity project in Settings → Agents.</p>;
  const go = async (repo: Repo, force: boolean) => {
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
    }
  };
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
      {ask && (
        <ConfirmDialog
          title="Test without its uncommitted changes?"
          yes="Test anyway"
          close={() => setAsk(null)}
          confirm={() => void go(ask.repo, true)}
        >
          <p>
            Its worktree has {ask.uncommitted} uncommitted change{ask.uncommitted === 1 ? '' : 's'}, which won’t come along: only what’s committed on <code>{session.branch}</code> does. Ask
            its agent to commit first, or test what’s there.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
