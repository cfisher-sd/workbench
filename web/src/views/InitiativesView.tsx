import { useEffect, useState, type CSSProperties, type FormEvent, type MouseEvent } from 'react';
import { lookOf } from '../../../shared/look.ts';
import { childrenOf, descendantsOf, dueLabel, initiativeOrder, pathOf, type Item, type ItemKind } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { FlagNote } from '../components/FlagNote.tsx';
import { InitiativeBoard } from '../components/InitiativeBoard.tsx';
import { go } from '../route.ts';
import { ItemDetail } from '../components/ItemDetail.tsx';
import { LinkChips } from '../components/LinkChips.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { useNow } from '../useNow.ts';

/** An initiative's own header colour and pattern (see shared/look.ts). */
function look(id: string, className: string): { className: string; style: CSSProperties } {
  const { hue, pattern } = lookOf(id);
  return { className: `${className} look look-${pattern}`, style: { '--look-hue': hue } as CSSProperties };
}

const IMPORTANCE: Record<number, string> = { 3: 'high', 2: 'medium', 1: 'low' };

/**
 * Long-term initiatives as a board: each one a full-height column, pinned ones first, then the most
 * recently active; the board scrolls sideways. Inside a column everything is open and stacked, and the
 * column scrolls on its own.
 */
export function InitiativesView({ items, focus }: { items: Item[]; focus?: string }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  // Sub-initiatives start open; this holds the ones you folded (or, done ones, opened).
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<string | null>(null);

  // Arriving at an initiative (from a task's chip): unfold everything above it and bring it into view.
  useEffect(() => {
    if (!focus || focus.startsWith('board:')) return;
    setToggled((cur) => {
      const next = new Set(cur);
      for (const p of [...pathOf(items, focus), items.find((i) => i.id === focus)]) if (p && p.status === 'open') next.delete(p.id);
      return next;
    });
    setTimeout(() => document.getElementById(`item-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' }), 50);
    // Only when the focus changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const toggle = (id: string) =>
    setToggled((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // An initiative opened full screen: its tasks on a board.
  const boardItem = focus?.startsWith('board:') ? items.find((i) => i.id === focus.slice(6) && i.kind === 'initiative') : undefined;
  if (boardItem) return <InitiativeBoard key={boardItem.id} item={boardItem} items={items} />;

  const top = childrenOf(items, null).filter((i) => i.kind === 'initiative');
  const openTop = initiativeOrder(items, top.filter((i) => i.status === 'open'));
  const closedTop = top.filter((i) => i.status !== 'open');
  const ctx: Ctx = { items, now, toggled, toggle, editing, setEditing, onError: setError };

  return (
    <section className="page init-page">
      <div className="init-page-head">
        <div>
          <h1>Initiatives</h1>
          <p className="muted small">Pinned first, then the most recently active. Each holds tasks and sub-initiatives, and links to any number of Jira tickets.</p>
        </div>
        <AddItem kind="initiative" parentId={null} placeholder="Add an initiative" onError={setError} compact />
      </div>
      {error && <p className="error">{error}</p>}
      <div className="init-board">
        {openTop.length === 0 && <p className="muted">No open initiatives.</p>}
        {openTop.map((i) => (
          <InitiativeColumn key={i.id} item={i} ctx={ctx} />
        ))}
        {closedTop.length > 0 && (
          <section className="init-col done-col">
            <div className="init-col-head">
              <h2 className="init-col-title muted">
                Done and dropped <span className="count">{closedTop.length}</span>
              </h2>
            </div>
            <div className="init-col-body">
              <ul className="initiatives">
                {closedTop.map((i) => (
                  <InitiativeNode key={i.id} item={i} ctx={ctx} depth={1} />
                ))}
              </ul>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}

interface Ctx {
  items: Item[];
  now: Date;
  toggled: Set<string>;
  toggle: (id: string) => void;
  editing: string | null;
  setEditing: (id: string | null) => void;
  onError: (m: string | null) => void;
}

/** An initiative's progress, target, importance and links. */
function InitMeta({ item, ctx }: { item: Item; ctx: Ctx }) {
  // A pip per task under it at any depth (dropped ones left out), filled when done.
  const tasks = descendantsOf(ctx.items, item.id).filter((i) => i.kind === 'task' && i.status !== 'dropped');
  const done = tasks.filter((t) => t.status === 'done').length;
  return (
    <span className="init-meta">
      {tasks.length > 0 && (
        <span className="pips" role="img" aria-label={`${done} of ${tasks.length} tasks done`}>
          {tasks.map((t) => (
            <span key={t.id} className={`pip${t.status === 'done' ? ' done' : ''}`} title={`${t.title}${t.status === 'done' ? ' (done)' : ''}`} />
          ))}
        </span>
      )}
      {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, ctx.now)}</span>}
      {item.importance !== null && <span className={`pill importance-${item.importance}`}>{IMPORTANCE[item.importance]} importance</span>}
      {item.status === 'dropped' && <span className="pill">dropped</span>}
      {item.closedBy === 'jira' && <span className="pill">closed by Jira</span>}
      <LinkChips links={item.links} />
    </span>
  );
}

/** A top-level initiative: its head stays put, its contents scroll. */
function InitiativeColumn({ item, ctx }: { item: Item; ctx: Ctx }) {
  const { items, editing, setEditing, onError } = ctx;
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));
  return (
    <section id={`item-${item.id}`} className={`init-col${item.pinnedFirst ? ' pinned' : ''}`}>
      <div {...look(item.id, 'init-col-head')} onDoubleClick={openBoardOn(item)} title="Double-click to open full screen">
        <div className="init-col-titlebar">
          <h2 className="init-col-title" title={item.title}>
            {item.title}
          </h2>
          <span className="row-actions">
            <button
              type="button"
              className={`btn small icon-btn pin-btn${item.pinnedFirst ? ' on' : ''}`}
              aria-pressed={item.pinnedFirst}
              aria-label={item.pinnedFirst ? `Unpin ${item.title}` : `Pin ${item.title}`}
              title={item.pinnedFirst ? 'Pinned: first on this board, and +10 on the day plan. Press to unpin.' : 'Pin it first, and score its work higher on the day plan'}
              onClick={() => act(api.updateItem(item.id, { pinnedFirst: !item.pinnedFirst }))}
            >
              📌
            </button>
            <BoardButton item={item} />
            <EditButton item={item} editing={editing === item.id} onClick={() => setEditing(editing === item.id ? null : item.id)} />
          </span>
        </div>
      </div>
      <div className="init-col-meta">
        <InitMeta item={item} ctx={ctx} />
        <FlagNote item={item} />
      </div>
      <div className="init-col-body">
        {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={onError} />}
        <InitContents item={item} ctx={ctx} depth={0} adding={false} />
      </div>
      <div className="init-col-foot">
        <AddItem kind="task" parentId={item.id} placeholder="Add a task" onError={onError} compact />
        <AddItem kind="initiative" parentId={item.id} placeholder="Add a sub-initiative" onError={onError} compact />
      </div>
    </section>
  );
}

/** What an initiative holds, stacked: notes, open tasks, sub-initiatives, adding, then what's finished. */
function InitContents({ item, ctx, depth, adding = true }: { item: Item; ctx: Ctx; depth: number; adding?: boolean }) {
  const { items, now, editing, setEditing, onError } = ctx;
  const kids = childrenOf(items, item.id);
  const openSubs = kids.filter((k) => k.kind === 'initiative' && k.status === 'open');
  const openTasks = kids.filter((k) => k.kind === 'task' && k.status === 'open');
  const closedKids = kids.filter((k) => k.status !== 'open');
  return (
    <>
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
      {openTasks.length === 0 && openSubs.length === 0 && item.status === 'open' && <p className="muted small">Nothing here yet.</p>}
      {openSubs.length > 0 && (
        <ul className="initiatives">
          {openSubs.map((s, i) => (
            <InitiativeNode key={s.id} item={s} ctx={ctx} depth={depth + 1} move={{ up: i > 0, down: i < openSubs.length - 1 }} />
          ))}
        </ul>
      )}
      {adding && item.status === 'open' && (
        <div className="add-stack">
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
    </>
  );
}

/** A sub-initiative (or a finished one): a card in its column, open unless it's finished or you folded it. */
function InitiativeNode({ item, ctx, depth, move }: { item: Item; ctx: Ctx; depth: number; move?: { up: boolean; down: boolean } }) {
  const { items, toggled, toggle, editing, setEditing, onError } = ctx;
  const startsOpen = item.status === 'open';
  const isOpen = startsOpen !== toggled.has(item.id);
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));

  return (
    <li id={`item-${item.id}`} className={`card initiative depth-${Math.min(depth, 3)}${item.status !== 'open' ? ' is-done' : ''}`}>
      <div {...look(item.id, 'init-head')} onDoubleClick={openBoardOn(item)}>
        <button type="button" className="disclosure" aria-expanded={isOpen} aria-label={isOpen ? `Fold ${item.title}` : `Open ${item.title}`} onClick={() => toggle(item.id)}>
          {isOpen ? '▾' : '▸'}
        </button>
        <button type="button" className="init-title" onClick={() => toggle(item.id)}>
          {item.title}
        </button>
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
          <BoardButton item={item} />
          <EditButton item={item} editing={editing === item.id} onClick={() => setEditing(editing === item.id ? null : item.id)} />
        </span>
      </div>
      <InitMeta item={item} ctx={ctx} />
      <FlagNote item={item} />
      {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={onError} />}
      {isOpen && (
        <div className="init-body">
          <InitContents item={item} ctx={ctx} depth={depth} />
        </div>
      )}
    </li>
  );
}

/** Double-clicking a header opens it full screen, unless it's on one of the header's buttons. */
function openBoardOn(item: Item) {
  return (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('.row-actions, input, select, textarea')) return;
    window.getSelection()?.removeAllRanges();
    go({ kind: 'tab', tab: 'initiatives', focus: `board:${item.id}` });
  };
}

/** ⤢ opens the initiative full screen, its tasks on a board by stage. */
function BoardButton({ item }: { item: Item }) {
  return (
    <button type="button" className="btn small icon-btn" aria-label={`Open ${item.title} full screen`} title="Open full screen: tasks by stage" onClick={() => go({ kind: 'tab', tab: 'initiatives', focus: `board:${item.id}` })}>
      ⤢
    </button>
  );
}

/** ✎ opens an item's details; pressed, it closes them. */
function EditButton({ item, editing, onClick }: { item: Item; editing: boolean; onClick: () => void }) {
  const label = editing ? `Close ${item.title}` : `Edit ${item.title}`;
  return (
    <button type="button" className={`btn small icon-btn${editing ? ' on' : ''}`} aria-pressed={editing} aria-label={label} title={editing ? 'Close' : 'Edit'} onClick={onClick}>
      ✎
    </button>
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
