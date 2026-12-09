import { useState } from 'react';
import type { Item } from '../../../shared/items.ts';
import type { JiraState, JiraTicket } from '../../../shared/jira.ts';
import { api } from '../api.ts';

/** New tickets assigned to you that no item covers. Each one: make it a task or initiative, add it to an item, or dismiss it. */
export function JiraInbox({ jira, items, onError }: { jira: JiraState; items: readonly Item[]; onError: (m: string | null) => void }) {
  if (jira.inbox.length === 0) return null;
  return (
    <div className="card jira-inbox">
      <h2 className="list-head">
        New from Jira <span className="count">{jira.inbox.length}</span>
      </h2>
      <p className="muted small">Assigned to you, and not on any task or initiative yet. Its title follows Jira until you rename it.</p>
      <ul className="inbox-list">
        {jira.inbox.map((key) => {
          const t = jira.tickets[key];
          return t ? <InboxRow key={key} ticket={t} items={items} onError={onError} /> : null;
        })}
      </ul>
    </div>
  );
}

function InboxRow({ ticket, items, onError }: { ticket: JiraTicket; items: readonly Item[]; onError: (m: string | null) => void }) {
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const initiatives = items.filter((i) => i.kind === 'initiative' && i.status === 'open');
  const openItems = items.filter((i) => i.status === 'open');
  const run = async (p: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await p();
      onError(null);
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  };
  // `target` is "" (a task on its own), "under:<initiative id>" or "join:<item id>".
  const addTask = () => {
    if (target.startsWith('join:')) return run(() => api.ingestTicket(ticket.key, { itemId: target.slice(5) }));
    return run(() => api.ingestTicket(ticket.key, { kind: 'task', parentId: target.startsWith('under:') ? target.slice(6) : null }));
  };
  return (
    <li className="inbox-row">
      <div className="inbox-ticket">
        <a className={`chip chip-jira cat-${ticket.category}`} href={ticket.url} target="_blank" rel="noreferrer noopener">
          {ticket.key}
        </a>
        <span className="inbox-summary">{ticket.summary}</span>
        <span className="muted small">
          {ticket.issueType} · {ticket.status}
        </span>
      </div>
      <div className="row-actions wrap">
        <select aria-label={`Where ${ticket.key} goes`} value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
          <option value="">New task</option>
          {initiatives.length > 0 && (
            <optgroup label="New task under">
              {initiatives.map((i) => (
                <option key={i.id} value={`under:${i.id}`}>
                  {i.title}
                </option>
              ))}
            </optgroup>
          )}
          {openItems.length > 0 && (
            <optgroup label="Add to an existing item">
              {openItems.map((i) => (
                <option key={i.id} value={`join:${i.id}`}>
                  {i.kind === 'initiative' ? '◆ ' : ''}
                  {i.title}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button type="button" className="btn small primary" disabled={busy} onClick={addTask}>
          Add
        </button>
        <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api.ingestTicket(ticket.key, { kind: 'initiative' }))}>
          As initiative
        </button>
        <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api.dismissTicket(ticket.key))}>
          Dismiss
        </button>
      </div>
    </li>
  );
}
