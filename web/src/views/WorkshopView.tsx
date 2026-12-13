import { showItem } from '../route.ts';
import { useState, type FormEvent } from 'react';
import { splitItems, type WorkItem } from '../../../shared/workItems.ts';
import { api } from '../api.ts';

import { go } from '../route.ts';

/** Work items for improving Workbench itself. */
export function WorkshopView({ items, inbox }: { items: WorkItem[]; inbox: { id: string; title: string } | null }) {
  const { open, done } = splitItems(items);
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => p.then(() => setError(null), (e: Error) => setError(e.message));

  return (
    <section className="page">
      <h1>Workshop</h1>
      {inbox ? (
        <p className="muted lead">
          Quick add (✎ or ⌘I) files into{' '}
          <button type="button" className="link-btn inline" onClick={() => showItem(inbox.id)}>
            {inbox.title}
          </button>{' '}
          now, as tasks with where you were; this list moved there when it became the inbox. You can hide this tab in Settings.
        </p>
      ) : (
        <p className="muted lead">Improvements to Workbench itself. Add one from any page with the ✎ button or ⌘I, or make a project the inbox in its Setup.</p>
      )}
      <AddForm act={act} />
      {error && <p className="error">{error}</p>}
      <h2 className="list-head">
        Open <span className="count">{open.length}</span>
      </h2>
      {open.length === 0 && <p className="muted">Nothing open. Add the first thing you’d change.</p>}
      <ol className="work-items">
        {open.map((item, i) => (
          <ItemRow key={item.id} item={item} first={i === 0} last={i === open.length - 1} act={act} />
        ))}
      </ol>
      {done.length > 0 && (
        <details className="done-list">
          <summary>
            Done <span className="count">{done.length}</span>
          </summary>
          <ol className="work-items">
            {done.map((item) => (
              <ItemRow key={item.id} item={item} first last act={act} />
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

function AddForm({ act }: { act: (p: Promise<unknown>) => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [more, setMore] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await act(api.addWorkItem({ title, details, page: null }));
    setTitle('');
    setDetails('');
    setMore(false);
  };
  return (
    <form className="card add-form" onSubmit={submit}>
      <div className="add-row">
        <input aria-label="New work item" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="What should change?" />
        <button type="submit" className="btn primary" disabled={!title.trim()}>
          Add
        </button>
      </div>
      {more ? (
        <textarea aria-label="Details" rows={4} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Details (optional)" />
      ) : (
        <button type="button" className="link-btn" onClick={() => setMore(true)}>
          + Details
        </button>
      )}
    </form>
  );
}

function ItemRow({ item, first, last, act }: { item: WorkItem; first: boolean; last: boolean; act: (p: Promise<unknown>) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [details, setDetails] = useState(item.details);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isOpen = item.status === 'open';

  if (editing) {
    return (
      <li className="card work-item">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await act(api.updateWorkItem(item.id, { title, details }));
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditing(false);
          }}
        >
          <input aria-label="Title" autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
          <textarea aria-label="Details" rows={5} value={details} onChange={(e) => setDetails(e.target.value)} />
          <div className="row-actions">
            <button type="submit" className="btn primary small" disabled={!title.trim()}>
              Save
            </button>
            <button type="button" className="btn small" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className={`card work-item${isOpen ? '' : ' is-done'}`}>
      <div className="item-head">
        <h3>{item.title}</h3>
        {isOpen && (
          <span className="row-actions">
            <button type="button" className="btn small" disabled={first} aria-label={`Move “${item.title}” up`} onClick={() => act(api.moveWorkItem(item.id, -1))}>
              ↑
            </button>
            <button type="button" className="btn small" disabled={last} aria-label={`Move “${item.title}” down`} onClick={() => act(api.moveWorkItem(item.id, 1))}>
              ↓
            </button>
          </span>
        )}
      </div>
      {item.details && <p className="item-details">{item.details}</p>}
      <p className="item-meta">
        Added {new Date(item.createdAt).toLocaleString()}
        {item.page && <> · from {item.page}</>}
        {item.doneAt && <> · done {new Date(item.doneAt).toLocaleString()}</>}
      </p>
      <div className="row-actions wrap">
        {isOpen && (
          <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'agents', focus: `new:work:${item.id}` })}>
            Start session
          </button>
        )}
        <button type="button" className="btn small" onClick={() => act(api.updateWorkItem(item.id, { status: isOpen ? 'done' : 'open' }))}>
          {isOpen ? 'Mark done' : 'Reopen'}
        </button>
        {isOpen && (
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setTitle(item.title);
              setDetails(item.details);
              setEditing(true);
            }}
          >
            Edit
          </button>
        )}
        {confirmDelete ? (
          <>
            <span className="muted">Delete for good?</span>
            <button type="button" className="btn small danger" onClick={() => act(api.deleteWorkItem(item.id))}>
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
    </li>
  );
}
