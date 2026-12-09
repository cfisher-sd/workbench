import { useState, type FormEvent } from 'react';
import { localDay, taskSections, type Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import type { JiraState } from '../../../shared/jira.ts';
import { JiraInbox } from '../components/JiraInbox.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { ago } from '../time.ts';
import { useNow } from '../useNow.ts';

const SECTION_TITLES = { due: 'Due now', upcoming: 'Upcoming', nodate: 'No date' } as const;

/** Short-term tasks, grouped by when they're due. */
export function TasksView({ items, focus, jira }: { items: Item[]; focus?: string; jira: JiraState | null }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(focus ?? null);
  const sections = taskSections(items, now);
  const openCount = sections.due.length + sections.upcoming.length + sections.nodate.length;
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? null : id));

  return (
    <section className="page">
      <div className="page-head">
        <h1>Tasks</h1>
        {jira?.configured && <JiraSyncButton jira={jira} now={now.getTime()} onError={setError} />}
      </div>
      <p className="muted lead">
        Loose tasks, and anything due now. Tasks under an initiative live on <a href="#/initiatives">Initiatives</a>, and show here when they’re due or
        Jira reopened them.
      </p>
      <AddTask items={items} onError={setError} />
      {error && <p className="error">{error}</p>}
      {jira && <JiraInbox jira={jira} items={items} onError={setError} />}
      {openCount === 0 && <p className="muted">No open tasks.</p>}
      {(['due', 'upcoming', 'nodate'] as const).map((key) =>
        sections[key].length === 0 ? null : (
          <div key={key} className="task-section">
            <h2 className="list-head">
              {SECTION_TITLES[key]} <span className="count">{sections[key].length}</span>
            </h2>
            <ul className="tasks">
              {sections[key].map((t, i, list) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  items={items}
                  now={now}
                  open={openId === t.id}
                  toggle={() => toggle(t.id)}
                  onError={setError}
                  move={key === 'nodate' ? { up: i > 0, down: i < list.length - 1 } : undefined}
                />
              ))}
            </ul>
          </div>
        ),
      )}
      {sections.elsewhere > 0 && (
        <p className="muted small">
          {sections.elsewhere} more task{sections.elsewhere === 1 ? '' : 's'} under initiatives, not due yet. <a href="#/initiatives">See Initiatives</a>
        </p>
      )}
      {sections.done.length > 0 && (
        <details className="done-list">
          <summary>
            Done in the last 2 weeks <span className="count">{sections.done.length}</span>
          </summary>
          <ul className="tasks">
            {sections.done.map((t) => (
              <TaskRow key={t.id} task={t} items={items} now={now} open={openId === t.id} toggle={() => toggle(t.id)} onError={setError} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function AddTask({ items, onError }: { items: readonly Item[]; onError: (m: string | null) => void }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [parentId, setParentId] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const initiatives = items.filter((i) => i.kind === 'initiative' && i.status === 'open');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const added = await api.addItem({ kind: 'task', title, due: due || null, parentId: parentId || null });
      const shownHere = !added.parentId || (added.due !== null && added.due <= localDay(new Date()));
      setNote(shownHere ? null : `Added under ${initiatives.find((i) => i.id === added.parentId)?.title ?? 'its initiative'}. It’s on Initiatives until it’s due.`);
      setTitle('');
      setDue('');
      onError(null);
    } catch (err) {
      onError((err as Error).message);
    }
  };
  return (
    <form className="card add-form" onSubmit={submit}>
      <div className="add-row wrap">
        <input aria-label="New task" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task" />
        <input aria-label="Due" type="date" className="date" value={due} onChange={(e) => setDue(e.target.value)} />
        <select aria-label="Initiative" value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">No initiative</option>
          {initiatives.map((i) => (
            <option key={i.id} value={i.id}>
              {i.title}
            </option>
          ))}
        </select>
        <button type="submit" className="btn primary" disabled={!title.trim()}>
          Add
        </button>
      </div>
      {note && <p className="muted small">{note}</p>}
    </form>
  );
}

/** Fetch from Jira now: new tickets for the inbox, and the status of every linked ticket. */
function JiraSyncButton({ jira, now, onError }: { jira: JiraState; now: number; onError: (m: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const syncing = busy || jira.syncing;
  return (
    <div className="source">
      <span className={jira.error ? 'error small' : 'muted small'} title={jira.error ?? undefined}>
        {jira.error ? 'Jira sync failed' : jira.lastSync ? `Jira synced ${ago(jira.lastSync, now)}` : 'Jira not synced yet'}
      </span>
      <button
        type="button"
        className="btn small"
        disabled={syncing}
        onClick={async () => {
          setBusy(true);
          try {
            const state = await api.syncJira();
            onError(state.error);
          } catch (e) {
            onError((e as Error).message);
          }
          setBusy(false);
        }}
      >
        {syncing ? 'Syncing…' : 'Sync Jira'}
      </button>
    </div>
  );
}
