import { dueLabel, pathOf, type Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { TodayButton } from '../today.tsx';
import { go } from '../route.ts';
import { FlagNote } from './FlagNote.tsx';
import { ItemDetail } from './ItemDetail.tsx';
import { LinkChips } from './LinkChips.tsx';

interface Props {
  task: Item;
  items: readonly Item[];
  now: Date;
  open: boolean;
  toggle: () => void;
  onError: (m: string | null) => void;
  /** Show the initiative it sits under (the Tasks tab does; inside an initiative it's obvious). */
  showParent?: boolean;
  move?: { up: boolean; down: boolean };
}

/** One task: tick it off, see its due day, initiative and links; open it to edit. */
export function TaskRow({ task, items, now, open, toggle, onError, showParent = true, move }: Props) {
  const done = task.status !== 'open';
  const overdue = !done && task.due !== null && dueLabel(task.due, now).startsWith('overdue');
  const path = showParent ? pathOf(items, task.id) : [];
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));
  return (
    <li className={`task${done ? ' is-done' : ''}${task.status === 'dropped' ? ' is-dropped' : ''}${open ? ' is-open' : ''}`}>
      <div className="task-line">
        <input
          type="checkbox"
          aria-label={done ? `Reopen “${task.title}”` : `Mark “${task.title}” done`}
          checked={done}
          onChange={() => act(api.updateItem(task.id, { status: done ? 'open' : 'done' }))}
        />
        <div className="task-main">
        <button type="button" className="task-title" aria-expanded={open} onClick={toggle}>
          {task.title}
        </button>
        <span className="task-meta">
          {task.due && !done && <span className={`pill${overdue ? ' overdue' : ''}`}>{dueLabel(task.due, now)}</span>}
          {task.status === 'dropped' && <span className="pill">dropped</span>}
          {!done && task.stage !== 'todo' && <span className={`pill stage-${task.stage}`}>{task.stage === 'doing' ? 'in progress' : 'blocked'}</span>}
          {task.closedBy === 'jira' && <span className="pill">closed by Jira</span>}
          {path.length > 0 && (
            <button type="button" className="pill parent-chip" onClick={() => go({ kind: 'tab', tab: 'initiatives', focus: path[path.length - 1]!.id })}>
              {path.map((p) => p.title).join(' › ')}
            </button>
          )}
          <LinkChips links={task.links} />
          {task.notes && <span className="muted small" title={task.notes}>✎</span>}
        </span>
        </div>
        {!done && <TodayButton refId={`task:${task.id}`} onError={onError} />}
        {move && (
          <span className="row-actions">
            <button type="button" className="btn small" disabled={!move.up} aria-label={`Move “${task.title}” up`} onClick={() => act(api.moveItem(task.id, -1))}>
              ↑
            </button>
            <button type="button" className="btn small" disabled={!move.down} aria-label={`Move “${task.title}” down`} onClick={() => act(api.moveItem(task.id, 1))}>
              ↓
            </button>
          </span>
        )}
      </div>
      <FlagNote item={task} />
      {open && <ItemDetail key={task.id} item={task} items={items} onError={onError} />}
    </li>
  );
}
