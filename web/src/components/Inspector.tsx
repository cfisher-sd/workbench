import { useEffect, useState } from 'react';
import { dueLabel, lifecycleOf, LIFECYCLES, type Item } from '../../../shared/items.ts';
import { folderChildren } from '../../../shared/projects.ts';
import { api } from '../api.ts';
import { showItem } from '../route.ts';
import { AddChild } from './AddChild.tsx';
import { FlagNote } from './FlagNote.tsx';
import { DescriptionField, ItemDetail } from './ItemDetail.tsx';
import { ItemIcon } from './ItemIcon.tsx';
import { StageCounts } from './StageCounts.tsx';
import { TaskList } from './TaskList.tsx';
import { ThreadStages } from './ThreadStages.tsx';

/**
 * The inspector for one project, initiative or thread: its tasks, its description (a thread's in its
 * concept stage, beside its exploration and execution), what's under it, and its details.
 */
export function Inspector({ item, items, now, onError, openFile }: { item: Item; items: Item[]; now: Date; onError: (m: string | null) => void; openFile: (path: string) => void }) {
  const stage = item.kind === 'thread' ? lifecycleOf(item) : null;
  const under = folderChildren(items, item.id);
  return (
    <div className="inspect">
      <div className="inspect-meta">
        {stage && (
          <span className={`stage-pill stage-${stage}`} title={item.lifecycle ? 'Its stage, set by you (change it in its details)' : 'Its stage, worked out from what it has: notes, files or a chat make it exploration; a Jira ticket, execution'}>
            {LIFECYCLES.find((l) => l.stage === stage)!.title}
            {item.lifecycle ? ' •' : ''}
          </span>
        )}
        {item.status !== 'open' && <span className="pill">{item.status}</span>}
        {item.kind === 'project' && <StageCounts items={items} id={item.id} />}
        {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, now)}</span>}
        <FlagNote item={item} />
      </div>

      {item.kind === 'thread' ? (
        <>
          {/* Tasks first: reminders belong to no one stage. */}
          <TaskList item={item} onError={onError} />
          <ThreadStages item={item} onError={onError} openFile={openFile} />
        </>
      ) : (
        <>
          <section className="inspect-section">
            <DescriptionField item={item} onError={onError} rows={6} />
          </section>
          <TaskList item={item} onError={onError} />
        </>
      )}

      {under.length > 0 && (
        <section className="inspect-section">
          <h3>Inside</h3>
          <ul className="inspect-list">
            {under.map((k) => {
              const s = k.kind === 'thread' ? lifecycleOf(k) : null;
              return (
                <li key={k.id}>
                  <button type="button" className={`inspect-child${k.status !== 'open' ? ' is-done' : ''}`} onClick={() => showItem(k.id)}>
                    <ItemIcon item={k} />
                    <span className="node-title">{k.title}</span>
                    {s && <span className={`node-stage stage-${s}`}>{LIFECYCLES.find((l) => l.stage === s)!.title}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {item.status === 'open' && item.kind !== 'thread' && (
        <div className="inspect-add">
          <AddChild parent={item} onError={onError} />
        </div>
      )}

      {/* Tracked tasks (dated, Jira-linked, from the Tasks tab) are kept but not shown here for now. */}

      <section className="inspect-section">
        <h3>Details</h3>
        <ItemDetail item={item} items={items} onError={onError} onOpenFile={openFile} noDelete inspector />
      </section>
    </div>
  );
}

/** One file from a thread's folder, as text. */
export function FileView({ item, path, close }: { item: Item; path: string; close: () => void }) {
  const [file, setFile] = useState<{ text: string; binary: boolean; size: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read again whenever the thread changes (the folder is watched, so an edit shows here).
  useEffect(() => {
    let live = true;
    api.itemFile(item.id, path).then(
      (f) => live && (setFile(f), setError(null)),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [item.id, item.updatedAt, path]);
  return (
    <div className="inspect">
      <div className="inspect-head file-head">
        <button type="button" className="btn small" onClick={close} title={`Back to ${item.title}`}>
          ← {item.title}
        </button>
        <div className="inspect-title">
          <span className="inspect-kind">File</span>
          <h2 title={path}>📄 {path}</h2>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {file && (file.binary ? <p className="muted">Not text ({Math.round(file.size / 1024)} KB). Open its folder to see it.</p> : <pre className="file-text">{file.text}</pre>)}
    </div>
  );
}
