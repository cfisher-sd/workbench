import { useEffect, useState, type CSSProperties, type DragEvent, type FormEvent } from 'react';
import { BOARD_COLUMNS, boardColumn, descendantsOf, dueLabel, moveToColumn, pathOf, type BoardColumn, type Item } from '../../../shared/items.ts';
import { lookOf } from '../../../shared/look.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { TodayButton } from '../today.tsx';
import { useNow } from '../useNow.ts';
import { FlagNote } from './FlagNote.tsx';
import { ItemDetail } from './ItemDetail.tsx';
import { LinkChips } from './LinkChips.tsx';

const DRAG_TYPE = 'application/x-workbench-task';

/**
 * One initiative, full screen: its tasks at any depth (dropped ones left out) in To do, In progress,
 * Blocked and Done. Drag a card to another column, or use its menu. Escape or Back returns to the board.
 */
export function InitiativeBoard({ item, items }: { item: Item; items: Item[] }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [over, setOver] = useState<BoardColumn | null>(null);
  const back = () => go({ kind: 'tab', tab: 'initiatives', focus: item.id });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === 'Escape' && !t.closest('input, textarea, select, [contenteditable]')) back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  const tasks = descendantsOf(items, item.id).filter((i) => i.kind === 'task');
  const dropped = tasks.filter((t) => boardColumn(t) === null).length;
  const move = (t: Item, column: BoardColumn) => {
    const patch = moveToColumn(t, column);
    if (patch) api.updateItem(t.id, patch).then(() => setError(null), (e: Error) => setError(e.message));
  };
  const drop = (column: BoardColumn) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const t = tasks.find((x) => x.id === e.dataTransfer.getData(DRAG_TYPE));
    if (t) move(t, column);
  };
  const { hue, pattern } = lookOf(item.id);
  const parents = pathOf(items, item.id);

  return (
    <section className="page init-page board-page">
      <div className={`board-head look look-${pattern}`} style={{ '--look-hue': hue } as CSSProperties}>
        <button type="button" className="btn small" onClick={back} title="Back to Initiatives (Esc)">
          ← Initiatives
        </button>
        <div className="board-title">
          {parents.length > 0 && <p className="small board-path">{parents.map((p) => p.title).join(' › ')}</p>}
          <h1 title={item.title}>{item.title}</h1>
        </div>
        <span className="row-actions">
          <button
            type="button"
            className={`btn small icon-btn pin-btn${item.pinnedFirst ? ' on' : ''}`}
            aria-pressed={item.pinnedFirst}
            aria-label={item.pinnedFirst ? `Unpin ${item.title}` : `Pin ${item.title}`}
            title={item.pinnedFirst ? 'Pinned: press to unpin' : 'Pin it first on Initiatives'}
            hidden={item.parentId !== null}
            onClick={() => api.updateItem(item.id, { pinnedFirst: !item.pinnedFirst }).catch((e: Error) => setError(e.message))}
          >
            📌
          </button>
          <button type="button" className={`btn small icon-btn${editing === item.id ? ' on' : ''}`} aria-pressed={editing === item.id} aria-label={`Edit ${item.title}`} title="Edit" onClick={() => setEditing(editing === item.id ? null : item.id)}>
            ✎
          </button>
        </span>
      </div>
      <div className="board-meta">
        <LinkChips links={item.links} />
        {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, now)}</span>}
        {dropped > 0 && <span className="muted small">{dropped} dropped not shown</span>}
        <FlagNote item={item} />
      </div>
      {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={setError} />}
      {item.notes && editing !== item.id && <p className="item-details board-notes">{item.notes}</p>}
      {error && <p className="error">{error}</p>}

      <div className="board-columns">
        {BOARD_COLUMNS.map(({ column, title }) => {
          const cards = tasks.filter((t) => boardColumn(t) === column);
          return (
            <section
              key={column}
              className={`board-col col-${column}${over === column ? ' over' : ''}`}
              aria-label={title}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                setOver(column);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
              onDrop={drop(column)}
            >
              <h2 className="board-col-title">
                {title} <span className="count">{cards.length}</span>
              </h2>
              <ul className="board-cards">
                {cards.map((t) => (
                  <BoardCard key={t.id} t={t} board={item} items={items} now={now} column={column} editing={editing === t.id} onEdit={() => setEditing(editing === t.id ? null : t.id)} onMove={(c) => move(t, c)} onError={setError} />
                ))}
                {cards.length === 0 && <li className="muted small board-empty">Drop a task here</li>}
              </ul>
              {column === 'todo' && item.status === 'open' && <AddTask parentId={item.id} onError={setError} />}
            </section>
          );
        })}
      </div>
    </section>
  );
}

function BoardCard({
  t,
  board,
  items,
  now,
  column,
  editing,
  onEdit,
  onMove,
  onError,
}: {
  t: Item;
  board: Item;
  items: Item[];
  now: Date;
  column: BoardColumn;
  editing: boolean;
  onEdit: () => void;
  onMove: (c: BoardColumn) => void;
  onError: (m: string | null) => void;
}) {
  // A task in a sub-initiative says which.
  const under = t.parentId !== board.id ? items.find((i) => i.id === t.parentId) : undefined;
  const overdue = t.status === 'open' && t.due !== null && dueLabel(t.due, now).startsWith('overdue');
  return (
    <li
      className={`board-card${editing ? ' is-open' : ''}`}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, t.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      <div className="board-card-head">
        <button type="button" className="board-card-title" aria-expanded={editing} onClick={onEdit}>
          {t.title}
        </button>
        <select className="board-move" aria-label={`Move “${t.title}” to`} value={column} onChange={(e) => onMove(e.target.value as BoardColumn)}>
          {BOARD_COLUMNS.map((c) => (
            <option key={c.column} value={c.column}>
              {c.title}
            </option>
          ))}
        </select>
      </div>
      <div className="board-card-meta">
        {under && (
          <button type="button" className="pill parent-chip" title="Open its board" onClick={() => go({ kind: 'tab', tab: 'initiatives', focus: `board:${under.id}` })}>
            {under.title}
          </button>
        )}
        {t.due && t.status === 'open' && <span className={`pill${overdue ? ' overdue' : ''}`}>{dueLabel(t.due, now)}</span>}
        <LinkChips links={t.links} />
        {t.status === 'open' && <TodayButton refId={`task:${t.id}`} onError={onError} />}
      </div>
      <FlagNote item={t} />
      {editing && <ItemDetail key={t.id} item={t} items={items} onError={onError} />}
    </li>
  );
}

function AddTask({ parentId, onError }: { parentId: string; onError: (m: string | null) => void }) {
  const [title, setTitle] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      await api.addItem({ kind: 'task', title, parentId });
      setTitle('');
      onError(null);
    } catch (err) {
      onError((err as Error).message);
    }
  };
  return (
    <form className="add-row compact board-add" onSubmit={submit}>
      <input aria-label="Add a task" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task" />
      <button type="submit" className="btn small" disabled={!title.trim()}>
        Add
      </button>
    </form>
  );
}
