import { useEffect, useState, type DragEvent } from 'react';
import { descendantsOf, dueLabel, lifecycleOf, LIFECYCLES, pathOf, type Item, type Lifecycle } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { useNow } from '../useNow.ts';
import { AddChild, EditButton, EntryCard, look, RevealButton, StageCounts } from '../views/ProjectsView.tsx';
import { FlagNote } from './FlagNote.tsx';
import { ItemDetail } from './ItemDetail.tsx';
import { LinkChips } from './LinkChips.tsx';
import { TaskRow } from './TaskRow.tsx';

const DRAG_TYPE = 'application/x-workbench-entry';

/**
 * One initiative, full screen: its open entries at any depth in Concept, Exploration and Execution, and
 * its open tasks beside them. An entry's stage is worked out from what it has; dragging it to another
 * column sets it by hand (dragging it back to the worked-out one clears that). Escape or Back returns.
 */
export function InitiativeBoard({ item, items }: { item: Item; items: Item[] }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [over, setOver] = useState<Lifecycle | null>(null);
  // Back to its project, this initiative in view.
  const back = () => go({ kind: 'tab', tab: 'projects', focus: item.id });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === 'Escape' && !t.closest('input, textarea, select, [contenteditable]')) back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  const below = descendantsOf(items, item.id);
  const entries = below.filter((i) => i.kind === 'entry' && i.status === 'open');
  const tasks = below.filter((i) => i.kind === 'task' && i.status === 'open');
  const finished = below.filter((i) => (i.kind === 'entry' || i.kind === 'task') && i.status === 'done').length;
  const setStage = (e: Item, stage: Lifecycle) => {
    if (lifecycleOf(e) === stage) return;
    const auto = lifecycleOf({ ...e, lifecycle: null });
    api.updateItem(e.id, { lifecycle: stage === auto ? null : stage }).then(() => setError(null), (err: Error) => setError(err.message));
  };
  const drop = (stage: Lifecycle) => (ev: DragEvent) => {
    ev.preventDefault();
    setOver(null);
    const e = entries.find((x) => x.id === ev.dataTransfer.getData(DRAG_TYPE));
    if (e) setStage(e, stage);
  };
  const parents = pathOf(items, item.id);
  const ctx = { items, now, editing, setEditing, onError: setError };
  /** The sub-initiative a card sits in, when it isn't this one. */
  const underChip = (x: Item) => {
    const under = pathOf(items, x.id).filter((p) => p.kind === 'initiative').pop();
    return under && under.id !== item.id ? (
      <button type="button" className="pill parent-chip" title="Open it full screen" onClick={() => go({ kind: 'tab', tab: 'projects', focus: `board:${under.id}` })}>
        {under.title}
      </button>
    ) : null;
  };

  return (
    <section className="page init-page board-page">
      <div {...look(item.id, 'board-head')}>
        <button type="button" className="btn small" onClick={back} title="Back to its project (Esc)">
          ← {pathOf(items, item.id).find((p) => p.kind === 'project')?.title ?? 'No project'}
        </button>
        <div className="board-title">
          {parents.length > 0 && <p className="small board-path">{parents.map((p) => p.title).join(' › ')}</p>}
          <h1 title={item.title}>{item.title}</h1>
        </div>
        <span className="row-actions">
          <RevealButton item={item} onError={setError} />
          <EditButton item={item} editing={editing === item.id} onClick={() => setEditing(editing === item.id ? null : item.id)} />
        </span>
      </div>
      <div className="board-meta">
        <StageCounts items={items} id={item.id} />
        <LinkChips links={item.links} />
        {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, now)}</span>}
        {finished > 0 && <span className="muted small">{finished} done not shown</span>}
        <FlagNote item={item} />
      </div>
      {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={setError} />}
      {item.notes && editing !== item.id && <p className="item-details board-notes">{item.notes}</p>}
      {error && <p className="error">{error}</p>}

      <div className="board-columns">
        {LIFECYCLES.map(({ stage, title }) => {
          const cards = entries.filter((e) => lifecycleOf(e) === stage);
          return (
            <section
              key={stage}
              className={`board-col col-${stage}${over === stage ? ' over' : ''}`}
              aria-label={title}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                setOver(stage);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
              onDrop={drop(stage)}
            >
              <h2 className="board-col-title">
                <span className={`stage-chip stage-${stage}`}>{title}</span> <span className="count">{cards.length}</span>
              </h2>
              <ul className="board-cards entries">
                {cards.map((e) => (
                  <EntryCard
                    key={e.id}
                    item={e}
                    ctx={ctx}
                    extra={underChip(e)}
                    liProps={{
                      draggable: editing !== e.id,
                      onDragStart: (ev) => {
                        ev.dataTransfer.setData(DRAG_TYPE, e.id);
                        ev.dataTransfer.effectAllowed = 'move';
                      },
                    }}
                  />
                ))}
                {cards.length === 0 && <li className="muted small board-empty">{STAGE_HINT[stage]}</li>}
              </ul>
              {stage === 'concept' && item.status === 'open' && <AddChild parent={item} onError={setError} only={['entry']} />}
            </section>
          );
        })}
        <section className="board-col col-tasks" aria-label="Tasks">
          <h2 className="board-col-title">
            Tasks <span className="count">{tasks.length}</span>
          </h2>
          <ul className="board-cards tasks">
            {tasks.map((t) => (
              <TaskRow key={t.id} task={t} items={items} now={now} open={editing === t.id} toggle={() => setEditing(editing === t.id ? null : t.id)} onError={setError} showParent={t.parentId !== item.id} />
            ))}
            {tasks.length === 0 && <li className="muted small board-empty">No open tasks.</li>}
          </ul>
          {item.status === 'open' && <AddChild parent={item} onError={setError} only={['task']} />}
        </section>
      </div>
    </section>
  );
}

const STAGE_HINT: Record<Lifecycle, string> = {
  concept: 'New entries start here.',
  exploration: 'Entries with a chat, notes or files.',
  execution: 'Entries with Jira tickets.',
};
