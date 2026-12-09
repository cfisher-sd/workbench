import { useEffect, useState, type FormEvent } from 'react';
import { childrenOf, dueLabel, pathOf, progress, type Item, type ItemKind } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { FlagNote } from '../components/FlagNote.tsx';
import { ItemDetail } from '../components/ItemDetail.tsx';
import { LinkChips } from '../components/LinkChips.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { useNow } from '../useNow.ts';

/** Long-term initiatives, each a tree of sub-initiatives and tasks. */
export function InitiativesView({ items, focus }: { items: Item[]; focus?: string }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<string | null>(null);

  // Arriving at an initiative (from a task's chip): open it and everything above it.
  useEffect(() => {
    if (!focus) return;
    setExpanded((cur) => new Set([...cur, focus, ...pathOf(items, focus).map((p) => p.id)]));
    setTimeout(() => document.getElementById(`item-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    // Only when the focus changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const toggle = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const top = childrenOf(items, null).filter((i) => i.kind === 'initiative');
  const openTop = top.filter((i) => i.status === 'open');
  const closedTop = top.filter((i) => i.status !== 'open');
  const ctx: Ctx = { items, now, expanded, toggle, editing, setEditing, onError: setError };

  return (
    <section className="page">
      <h1>Initiatives</h1>
      <p className="muted lead">Longer-term work. Each can hold tasks and sub-initiatives, and link to any number of Jira tickets.</p>
      <AddItem kind="initiative" parentId={null} placeholder="Add an initiative" onError={setError} />
      {error && <p className="error">{error}</p>}
      {openTop.length === 0 && <p className="muted">No open initiatives.</p>}
      <ul className="initiatives">
        {openTop.map((i, idx) => (
          <InitiativeNode key={i.id} item={i} ctx={ctx} depth={0} move={{ up: idx > 0, down: idx < openTop.length - 1 }} />
        ))}
      </ul>
      {closedTop.length > 0 && (
        <details className="done-list">
          <summary>
            Done and dropped <span className="count">{closedTop.length}</span>
          </summary>
          <ul className="initiatives">
            {closedTop.map((i) => (
              <InitiativeNode key={i.id} item={i} ctx={ctx} depth={0} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

interface Ctx {
  items: Item[];
  now: Date;
  expanded: Set<string>;
  toggle: (id: string) => void;
  editing: string | null;
  setEditing: (id: string | null) => void;
  onError: (m: string | null) => void;
}

function InitiativeNode({ item, ctx, depth, move }: { item: Item; ctx: Ctx; depth: number; move?: { up: boolean; down: boolean } }) {
  const { items, now, expanded, toggle, editing, setEditing, onError } = ctx;
  const isOpen = expanded.has(item.id);
  const { done, total } = progress(items, item.id);
  const kids = childrenOf(items, item.id);
  const subs = kids.filter((k) => k.kind === 'initiative');
  const openSubs = subs.filter((k) => k.status === 'open');
  const tasks = kids.filter((k) => k.kind === 'task');
  const openTasks = tasks.filter((k) => k.status === 'open');
  const closedKids = kids.filter((k) => k.status !== 'open');
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));

  return (
    <li id={`item-${item.id}`} className={`card initiative depth-${Math.min(depth, 3)}${item.status !== 'open' ? ' is-done' : ''}`}>
      <div className="init-head">
        <button type="button" className="disclosure" aria-expanded={isOpen} aria-label={isOpen ? `Collapse ${item.title}` : `Expand ${item.title}`} onClick={() => toggle(item.id)}>
          {isOpen ? '▾' : '▸'}
        </button>
        <button type="button" className="init-title" onClick={() => toggle(item.id)}>
          {item.title}
        </button>
        <span className="init-meta">
          {total > 0 && (
            <span className="progress" title={`${done} of ${total} tasks done`}>
              <span className="progress-bar">
                <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
              </span>
              <span className="muted small">
                {done}/{total}
              </span>
            </span>
          )}
          {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, now)}</span>}
          {item.status === 'dropped' && <span className="pill">dropped</span>}
          {item.closedBy === 'jira' && <span className="pill">closed by Jira</span>}
          <LinkChips links={item.links} />
        </span>
        <span className="row-actions">
          {move && (
            <>
              <button type="button" className="btn small" disabled={!move.up} aria-label={`Move ${item.title} up`} onClick={() => act(api.moveItem(item.id, -1))}>
                ↑
              </button>
              <button type="button" className="btn small" disabled={!move.down} aria-label={`Move ${item.title} down`} onClick={() => act(api.moveItem(item.id, 1))}>
                ↓
              </button>
            </>
          )}
          <button type="button" className="btn small" aria-pressed={editing === item.id} onClick={() => setEditing(editing === item.id ? null : item.id)}>
            {editing === item.id ? 'Close' : 'Edit'}
          </button>
        </span>
      </div>
      <FlagNote item={item} />
      {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={onError} />}
      {isOpen && (
        <div className="init-body">
          {item.notes && editing !== item.id && <p className="item-details">{item.notes}</p>}
          {openTasks.length > 0 && (
            <ul className="tasks">
              {openTasks.map((t, i) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  items={items}
                  now={now}
                  open={editing === t.id}
                  toggle={() => setEditing(editing === t.id ? null : t.id)}
                  onError={onError}
                  showParent={false}
                  move={{ up: i > 0, down: i < openTasks.length - 1 }}
                />
              ))}
            </ul>
          )}
          {openSubs.length > 0 && (
            <ul className="initiatives">
              {openSubs.map((s, i) => (
                <InitiativeNode key={s.id} item={s} ctx={ctx} depth={depth + 1} move={{ up: i > 0, down: i < openSubs.length - 1 }} />
              ))}
            </ul>
          )}
          {item.status === 'open' && (
            <div className="add-pair">
              <AddItem kind="task" parentId={item.id} placeholder="Add a task" onError={onError} compact />
              <AddItem kind="initiative" parentId={item.id} placeholder="Add a sub-initiative" onError={onError} compact />
            </div>
          )}
          {closedKids.length > 0 && (
            <details className="done-list nested">
              <summary>
                Done and dropped <span className="count">{closedKids.length}</span>
              </summary>
              <ul className="tasks">
                {closedKids.map((k) =>
                  k.kind === 'task' ? (
                    <TaskRow key={k.id} task={k} items={items} now={now} open={editing === k.id} toggle={() => setEditing(editing === k.id ? null : k.id)} onError={onError} showParent={false} />
                  ) : (
                    <InitiativeNode key={k.id} item={k} ctx={ctx} depth={depth + 1} />
                  ),
                )}
              </ul>
            </details>
          )}
        </div>
      )}
    </li>
  );
}

function AddItem({ kind, parentId, placeholder, onError, compact }: { kind: ItemKind; parentId: string | null; placeholder: string; onError: (m: string | null) => void; compact?: boolean }) {
  const [title, setTitle] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      await api.addItem({ kind, title, parentId });
      setTitle('');
      onError(null);
    } catch (err) {
      onError((err as Error).message);
    }
  };
  return (
    <form className={compact ? 'add-row compact' : 'card add-form'} onSubmit={submit}>
      <div className="add-row">
        <input aria-label={placeholder} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={placeholder} />
        <button type="submit" className={`btn${compact ? ' small' : ' primary'}`} disabled={!title.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}
