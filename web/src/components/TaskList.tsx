import { useState, type FormEvent } from 'react';
import type { Item } from '../../../shared/items.ts';
import { TASK_MAX, type TaskEdit, type TaskLine } from '../../../shared/taskList.ts';
import { api } from '../api.ts';
import { useAction } from '../useAction.ts';

/**
 * A project's, initiative's or thread's simple tasks: the checkbox lines of its folder's tasks.md, in
 * the file's order. Tick one, double-click to reword it, × to remove it, or add one at the bottom. It
 * folds like a stage: its header shows done/total.
 */
export function TaskList({ item, onError }: { item: Item; onError: (m: string | null) => void }) {
  const [text, setText] = useState('');
  const { busy, run: act } = useAction(onError);
  const [editing, setEditing] = useState<number | null>(null);
  const tasks = item.taskList;
  const open = tasks.filter((t) => !t.done).length;

  // True if the edit went through.
  const run = async (edit: TaskEdit) => (await act(() => api.editTaskList(item.id, edit).then(() => true))) ?? false;
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!busy && text.trim() && (await run({ op: 'add', text }))) setText('');
  };

  return (
    <details className="stage-section stage-tasks task-list" open>
      <summary>
        <span className="stage-name">Tasks</span>
        {tasks.length > 0 ? (
          <span className="count task-tally" aria-label={`${tasks.length - open} of ${tasks.length} done`}>
            {tasks.length - open}/{tasks.length}
          </span>
        ) : (
          <span className="count">0</span>
        )}
      </summary>
      <div className="stage-body task-body">
        {tasks.length > 0 && (
          <ul className="checklist">
            {tasks.map((t) => (
              <Row key={`${t.line}:${t.text}`} t={t} busy={busy} editing={editing === t.line} setEditing={(on) => setEditing(on ? t.line : null)} run={run} />
            ))}
          </ul>
        )}
        {item.status === 'open' && (
          <form className="checklist-add" onSubmit={add}>
            <input value={text} maxLength={TASK_MAX} placeholder="Add a task, then Enter" aria-label="Add a task" onChange={(e) => setText(e.target.value)} />
          </form>
        )}
      </div>
    </details>
  );
}

function Row({ t, busy, editing, setEditing, run }: { t: TaskLine; busy: boolean; editing: boolean; setEditing: (on: boolean) => void; run: (e: TaskEdit) => Promise<boolean> }) {
  const [draft, setDraft] = useState(t.text);
  const save = async () => {
    const next = draft.trim();
    if (next && next !== t.text) await run({ op: 'rename', line: t.line, expect: t.text, text: next });
    setEditing(false);
  };
  return (
    <li className={`check-row${t.done ? ' done' : ''}`}>
      <input type="checkbox" checked={t.done} disabled={busy} aria-label={t.done ? `Untick ${t.text}` : `Tick ${t.text}`} onChange={(e) => void run({ op: 'tick', line: t.line, expect: t.text, done: e.target.checked })} />
      {editing ? (
        <input
          className="check-edit"
          autoFocus
          value={draft}
          maxLength={TASK_MAX}
          aria-label="Task"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              setDraft(t.text);
              setEditing(false);
            }
          }}
        />
      ) : (
        <span
          className="check-text"
          title="Double-click to reword"
          onDoubleClick={() => {
            setDraft(t.text);
            setEditing(true);
          }}
        >
          {t.text}
        </span>
      )}
      <button type="button" className="check-remove" disabled={busy} aria-label={`Remove ${t.text}`} title="Remove" onClick={() => void run({ op: 'remove', line: t.line, expect: t.text })}>
        ×
      </button>
    </li>
  );
}
