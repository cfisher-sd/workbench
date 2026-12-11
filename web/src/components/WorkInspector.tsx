import type { Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import { useTicket } from '../jiraContext.ts';
import { showItem } from '../route.ts';
import { DescriptionField } from './ItemDetail.tsx';
import { keyOf } from './WorkList.tsx';

/**
 * A work item in the inspector: its Jira ticket (summary, status, assignee, opening Jira), notes for its
 * agent, and what its agent made (branch, PR). Its agent is the panel beside it.
 */
export function WorkInspector({ item, thread, session, onError }: { item: Item; thread: Item | null; session: Session | null; onError: (m: string | null) => void }) {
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
        </section>
      )}
    </div>
  );
}
