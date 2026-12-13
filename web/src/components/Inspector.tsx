import { useEffect, useState } from 'react';
import { stageOf, STAGE_TITLES, type Item } from '../../../shared/items.ts';
import type { Session } from '../../../shared/agents.ts';
import { folderChildren } from '../../../shared/projects.ts';
import { api } from '../api.ts';
import { showItem } from '../route.ts';
import { AddChild } from './AddChild.tsx';
import { FlagNote } from './FlagNote.tsx';
import { DescriptionField } from './ItemDetail.tsx';
import { LinkChips } from './LinkChips.tsx';
import { reportTo } from '../useAction.ts';
import { ItemIcon } from './ItemIcon.tsx';
import { StageCounts } from './StageCounts.tsx';
import { TaskList } from './TaskList.tsx';
import { ThreadStages } from './ThreadStages.tsx';
import { ProjectSetupPanel } from './ProjectSetup.tsx';

/**
 * The inspector for one project, initiative or thread. A project: its description, tasks and children.
 * A thread or initiative: its tasks, then its stages (an initiative's children under its concept). An
 * initiative's importance sits in the row at the top; its history is the tab under the inspector.
 */
export function Inspector({ item, items, sessions, onError, openFile, openEnv }: { item: Item; items: Item[]; sessions: readonly Session[]; onError: (m: string | null) => void; openFile: (path: string) => void; openEnv?: (id: string) => void }) {
  const under = folderChildren(items, item.id);
  return (
    <div className="inspect">
      <div className="inspect-meta">
        {item.status !== 'open' && <span className="pill">{item.status}</span>}
        {item.kind === 'project' && <StageCounts items={items} id={item.id} />}
        {item.kind === 'initiative' && (
          <label className="importance" title="Counts toward the day plan’s score for everything under it">
            <span className="muted small">Importance</span>
            <select value={item.importance ?? ''} onChange={(e) => void reportTo(onError)(api.updateItem(item.id, { importance: e.target.value ? (Number(e.target.value) as 1 | 2 | 3) : null }))}>
              <option value="">Medium (not set)</option>
              <option value="3">High</option>
              <option value="2">Medium</option>
              <option value="1">Low</option>
            </select>
          </label>
        )}
        <FlagNote item={item} />
      </div>

      {item.kind === 'project' ? (
        <>
          <section className="inspect-section">
            <DescriptionField item={item} onError={onError} rows={6} />
          </section>
          <TaskList item={item} onError={onError} />
          {under.length > 0 && (
            <section className="inspect-section">
              <h3>Children</h3>
              <ul className="inspect-list">
                {under.map((k) => {
                  const s = k.kind === 'task' ? null : stageOf(k);
                  return (
                    <li key={k.id}>
                      <button type="button" className={`inspect-child${k.status !== 'open' ? ' is-done' : ''}`} onClick={() => showItem(k.id)}>
                        <ItemIcon item={k} />
                        <span className="node-title">{k.title}</span>
                        {s && <span className={`node-stage stage-${s}`}>{STAGE_TITLES[s]}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {item.status === 'open' && (
            <div className="inspect-add">
              <AddChild parent={item} onError={onError} />
            </div>
          )}
          {item.links.length > 0 && (
            <section className="inspect-section">
              <h3>Links</h3>
              <LinkChips links={item.links} onRemove={(id) => void reportTo(onError)(api.removeLink(item.id, id))} />
            </section>
          )}
          <ProjectSetupPanel item={item} sessions={sessions} onError={onError} openEnv={openEnv ?? (() => undefined)} />
        </>
      ) : (
        <>
          {/* Tasks first: reminders belong to no one stage. An initiative looks like a thread, its children above its stages. */}
          <TaskList item={item} onError={onError} />
          <ThreadStages item={item} items={items} sessions={sessions} onError={onError} openFile={openFile} />
        </>
      )}

      {/* Tracked tasks (dated, Jira-linked, from the Tasks tab) are kept but not shown here for now. History is the tab under the inspector. */}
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
