import { useState } from 'react';
import { descendantsOf, parseJiraRef, type Item, type LinkDraft } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { CreateTicket } from './CreateTicket.tsx';
import { LinkChips } from './LinkChips.tsx';

/** Turns what you typed into a link: a Jira key or Jira URL, or any web link. */
export function linkFromText(text: string): LinkDraft | null {
  const t = text.trim();
  if (!t) return null;
  const isUrl = /^https?:\/\//i.test(t);
  const jira = parseJiraRef(t);
  if (jira && (!isUrl || /atlassian\.net|\/browse\//i.test(t))) return { type: 'jira', key: jira.key, url: jira.url };
  if (isUrl) return { type: 'url', url: t };
  return null;
}

/** Everything about one item, editable: shared by the Initiatives and Tasks tabs. */
export function ItemDetail({ item, items, onError }: { item: Item; items: readonly Item[]; onError: (msg: string | null) => void }) {
  const [title, setTitle] = useState(item.title);
  const [notes, setNotes] = useState(item.notes);
  const [linkText, setLinkText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));

  const below = new Set(descendantsOf(items, item.id).map((i) => i.id));
  const parents = items.filter((i) => i.kind === 'initiative' && i.id !== item.id && !below.has(i.id) && i.status === 'open');
  const hasChildren = items.some((i) => i.parentId === item.id);

  const addLink = () => {
    const link = linkFromText(linkText);
    if (!link) {
      onError('Paste a Jira key (SNAP-123), a Jira link, or a web link.');
      return;
    }
    void act(api.addLink(item.id, link)).then(() => setLinkText(''));
  };

  return (
    <div className="item-detail">
      <label className="field">
        <span>Title</span>
        <input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== item.title && act(api.updateItem(item.id, { title }))} />
      </label>
      <label className="field">
        <span>Notes</span>
        <textarea rows={item.kind === 'initiative' ? 6 : 3} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== item.notes && act(api.updateItem(item.id, { notes }))} />
      </label>
      <div className="detail-row">
        <label className="field inline">
          <span>{item.kind === 'initiative' ? 'Target date' : 'Due'}</span>
          <input type="date" value={item.due ?? ''} onChange={(e) => act(api.updateItem(item.id, { due: e.target.value || null }))} />
        </label>
        {item.kind === 'initiative' && (
          <label className="field inline" title="Counts toward the day plan’s score for everything under it">
            <span>Importance</span>
            <select value={item.importance ?? ''} onChange={(e) => act(api.updateItem(item.id, { importance: e.target.value ? (Number(e.target.value) as 1 | 2 | 3) : null }))}>
              <option value="">Not set (medium)</option>
              <option value="3">High</option>
              <option value="2">Medium</option>
              <option value="1">Low</option>
            </select>
          </label>
        )}
        <label className="field inline">
          <span>Under</span>
          <select value={item.parentId ?? ''} onChange={(e) => act(api.updateItem(item.id, { parentId: e.target.value || null }))}>
            <option value="">{item.kind === 'initiative' ? '(top level)' : '(no initiative)'}</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="field">
        <span>Links</span>
        <LinkChips links={item.links} onRemove={(id) => act(api.removeLink(item.id, id))} />
        <div className="add-row">
          <input
            value={linkText}
            placeholder="Jira key (SNAP-123), Jira link, or web link"
            onChange={(e) => setLinkText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addLink();
              }
            }}
          />
          <button type="button" className="btn small" disabled={!linkText.trim()} onClick={addLink}>
            Link
          </button>
        </div>
      </div>
      <label className="check small">
        <input type="checkbox" checked={item.pinned} onChange={(e) => act(api.updateItem(item.id, { pinned: e.target.checked }))} />
        Keep open even when all its Jira tickets are done
      </label>
      <div className="row-actions wrap detail-actions">
        {item.status === 'open' && (
          <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'agents', focus: `new:item:${item.id}` })}>
            Start session
          </button>
        )}
        {item.status === 'open' && !creating && (
          <button type="button" className="btn small" title="Make a Jira ticket for it and link it" onClick={() => setCreating(true)}>
            Create in Jira
          </button>
        )}
        <button type="button" className="btn small" title="Talk it through with Claude: no branch, nothing changed" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: `item:${item.id}` })}>
          Chat
        </button>
        <button
          type="button"
          className="btn small"
          title="Draft the follow-ups: move and comment on its Jira tickets, reply in its Slack threads, close it"
          onClick={() => act(api.startWrapUp({ itemId: item.id }).then(() => go({ kind: 'tab', tab: 'assistant' })))}
        >
          Wrap up
        </button>
        {item.status === 'open' ? (
          <>
            <button type="button" className="btn small" onClick={() => act(api.updateItem(item.id, { status: 'done' }))}>
              Mark done
            </button>
            <button type="button" className="btn small" onClick={() => act(api.updateItem(item.id, { status: 'dropped' }))}>
              Drop
            </button>
          </>
        ) : (
          <button type="button" className="btn small" onClick={() => act(api.updateItem(item.id, { status: 'open' }))}>
            Reopen
          </button>
        )}
        <button
          type="button"
          className="btn small"
          disabled={item.kind === 'initiative' && hasChildren}
          title={item.kind === 'initiative' && hasChildren ? 'Move or remove its items first' : undefined}
          onClick={() => act(api.updateItem(item.id, { kind: item.kind === 'task' ? 'initiative' : 'task' }))}
        >
          {item.kind === 'task' ? 'Make an initiative' : 'Make a task'}
        </button>
        {confirmDelete ? (
          <>
            <span className="muted small">{hasChildren ? 'Delete? Its items move up a level.' : 'Delete for good?'}</span>
            <button type="button" className="btn small danger" onClick={() => act(api.deleteItem(item.id))}>
              Delete
            </button>
            <button type="button" className="btn small" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className="btn small" onClick={() => setConfirmDelete(true)}>
            Delete…
          </button>
        )}
      </div>
      {made && <p className="muted small">Created {made} in Jira and linked it.</p>}
      {creating && (
        <CreateTicket
          item={item}
          onCancel={() => setCreating(false)}
          onDone={(key) => {
            setCreating(false);
            setMade(key);
          }}
        />
      )}
      <details className="history">
        <summary>History</summary>
        <ul>
          {[...item.history].reverse().map((h, i) => (
            <li key={i}>
              <span className="muted">{new Date(h.at).toLocaleString()}</span> · {h.text}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
