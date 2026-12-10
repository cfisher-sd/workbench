import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { canHold, childrenOf, descendantsOf, dueLabel, initiativeOrder, lifecycleOf, LIFECYCLES, pathOf, type Item } from '../../../shared/items.ts';
import { lookOf } from '../../../shared/look.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { useNow } from '../useNow.ts';
import { AddChild, LOOSE, NewItemDialog, RevealButton, StageCounts } from '../views/ProjectsView.tsx';
import { FlagNote } from './FlagNote.tsx';
import { ItemDetail } from './ItemDetail.tsx';
import { TaskRow } from './TaskRow.tsx';

const KIND_LABEL: Record<Item['kind'], string> = { project: 'Project', initiative: 'Initiative', entry: 'Entry', task: 'Task' };

/** Selecting an item shows it in the inspector, and puts it in the address (so the breadcrumbs follow). */
function select(id: string) {
  go({ kind: 'tab', tab: 'projects', focus: id });
}

/** What a folder item holds, as the explorer lists it: sub-initiatives (open, by activity, then closed), then entries. */
function folderChildren(items: readonly Item[], parentId: string | null): Item[] {
  const kids = childrenOf(items, parentId).filter((k) => k.kind === 'initiative' || k.kind === 'entry');
  const inits = kids.filter((k) => k.kind === 'initiative');
  const entries = kids.filter((k) => k.kind === 'entry');
  return [...initiativeOrder(items, inits.filter((k) => k.status === 'open')), ...entries.filter((k) => k.status === 'open'), ...inits.filter((k) => k.status !== 'open'), ...entries.filter((k) => k.status !== 'open')];
}

/**
 * A project as two panels: on the left an explorer laid out like its folder (initiatives, their
 * sub-initiatives and entries, each entry's files); on the right an inspector showing whatever you
 * selected. `selected` null is the project itself (or, outside any project, nothing).
 */
export function ProjectExplorer({ project, selected, items }: { project: Item | null; selected: Item | null; items: Item[] }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  // Initiatives start open and entries folded; this holds the ones you flipped.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  // The file open in the inspector, and the entry it's in: it shows only while that entry is selected.
  const [opened, setOpened] = useState<{ id: string; path: string } | null>(null);
  // The item a child is being added to, in the dialog.
  const [adding, setAdding] = useState<Item | null>(null);
  // The item about to be deleted, in the dialog.
  const [deleting, setDeleting] = useState<Item | null>(null);
  const shown = selected ?? project;
  const file = opened && opened.id === shown?.id ? opened.path : null;

  // A new selection: everything above it unfolds, and it comes into view.
  useEffect(() => {
    if (!selected) return;
    setFlipped((cur) => {
      const next = new Set(cur);
      // Above it are only initiatives (and the project), which are open unless flipped.
      for (const p of pathOf(items, selected.id)) next.delete(p.id);
      return next;
    });
    setTimeout(() => document.getElementById(`node-${selected.id}`)?.scrollIntoView({ block: 'nearest' }), 30);
    // Only when the selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  const isOpen = (i: Item) => (i.kind === 'entry') === flipped.has(i.id);
  const flip = (id: string) =>
    setFlipped((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const openFile = (entry: Item, path: string) => {
    setOpened({ id: entry.id, path });
    if (selected?.id !== entry.id) select(entry.id);
  };

  const top = folderChildren(items, project?.id ?? null).filter((i) => project !== null || i.kind === 'initiative');
  const split = useSplit();

  return (
    <div className="explorer-layout" ref={split.ref} style={{ '--explorer-w': `${split.width}px` } as CSSProperties}>
      <div className="pane">
        <nav className="explorer pane-body" aria-label="Project explorer">
          <ul className="tree" role="tree">
            {project && (
              <li role="treeitem" aria-selected={shown?.id === project.id}>
                <div className={`node-row node-project-row${shown?.id === project.id && !file ? ' selected' : ''}`}>
                  <button type="button" id={`node-${project.id}`} className="node node-project" onClick={() => select(project.id)}>
                    <span className="node-icon square" style={{ '--look-hue': lookOf(project.id).hue } as CSSProperties} aria-hidden="true" />
                    <span className="node-title">{project.title}</span>
                  </button>
                  <AddButton item={project} onAdd={setAdding} />
                </div>
              </li>
            )}
            {top.map((i) => (
              <Node key={i.id} item={i} items={items} depth={project ? 1 : 0} selected={shown?.id ?? null} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onAdd={setAdding} />
            ))}
            {top.length === 0 && <li className="muted small tree-empty">{project ? 'No initiatives yet: add one in the inspector.' : 'No initiatives outside a project.'}</li>}
          </ul>
        </nav>
        <div className="pane-foot" aria-hidden="true">Explorer</div>
      </div>
      <div
        className="splitter"
        role="separator"
        aria-orientation="vertical"
        aria-label="Explorer width"
        aria-valuenow={split.width}
        aria-valuemin={SPLIT_MIN}
        aria-valuemax={split.max}
        tabIndex={0}
        title="Drag to resize; double-click to reset"
        onPointerDown={split.onPointerDown}
        onKeyDown={split.onKeyDown}
        onDoubleClick={split.reset}
      />
      <div className="pane">
        <section className="inspector pane-body" aria-label="Inspector">
          {error && <p className="error">{error}</p>}
          {shown ? (
            file && shown.files.includes(file) ? (
              <FileView item={shown} path={file} close={() => setOpened(null)} />
            ) : (
              <Inspect key={shown.id} item={shown} items={items} now={now} onError={setError} openFile={(p) => setOpened({ id: shown.id, path: p })} />
            )
          ) : (
            <p className="muted">Initiatives outside any project (from Jira, say). Select one to see it; move it into a project from its details.</p>
          )}
        </section>
        <div className="pane-foot">
          <span aria-hidden="true">Inspector</span>
          {shown && !file && (
            <button type="button" className="btn small danger-quiet" title={`Delete ${shown.title}`} onClick={() => setDeleting(shown)}>
              Delete
            </button>
          )}
        </div>
      </div>
      {deleting && (
        <DeleteDialog
          item={deleting}
          items={items}
          close={() => setDeleting(null)}
          done={() => {
            const parent = deleting.parentId;
            setDeleting(null);
            // Up to what held it; a project goes back to the list.
            go({ kind: 'tab', tab: 'projects', focus: deleting.kind === 'project' ? undefined : (parent ?? LOOSE) });
          }}
        />
      )}
      {adding && (
        <NewItemDialog
          parent={adding}
          close={() => setAdding(null)}
          made={(made) => {
            setAdding(null);
            // A new folder item is selected; a new task shows in its parent's inspector.
            select(made.kind === 'task' ? (made.parentId ?? made.id) : made.id);
          }}
        />
      )}
    </div>
  );
}

const SPLIT_KEY = 'workbench.explorerWidth';
const SPLIT_MIN = 200;
const SPLIT_DEFAULT = 320;

/** The explorer's width: dragged (or arrowed) on the divider, kept between visits, never so wide the inspector vanishes. */
function useSplit() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(SPLIT_KEY));
    return Number.isFinite(saved) && saved >= SPLIT_MIN ? saved : SPLIT_DEFAULT;
  });
  const maxFor = () => Math.max(SPLIT_MIN, (ref.current?.clientWidth ?? 1200) - 320);
  const set = (w: number) => {
    const next = Math.round(Math.min(maxFor(), Math.max(SPLIT_MIN, w)));
    setWidth(next);
    localStorage.setItem(SPLIT_KEY, String(next));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const left = ref.current?.getBoundingClientRect().left ?? 0;
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => set(ev.clientX - left);
    const up = () => {
      document.body.classList.remove('resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') set(width - step);
    else if (e.key === 'ArrowRight') set(width + step);
    else if (e.key === 'Home') set(SPLIT_MIN);
    else if (e.key === 'End') set(maxFor());
    else return;
    e.preventDefault();
  };
  const reset = () => set(SPLIT_DEFAULT);
  return { ref, width: Math.min(width, maxFor()), max: maxFor(), onPointerDown, onKeyDown, reset };
}

/** The + on an explorer row (shown on hover): adds a child, in a dialog. Nothing for what can't hold anything, or is finished. */
function AddButton({ item, onAdd }: { item: Item; onAdd: (item: Item) => void }) {
  if (item.status !== 'open' || !(['initiative', 'entry', 'task'] as const).some((k) => canHold(item.kind, k))) return null;
  return (
    <button type="button" className="node-add" aria-label={`Add to ${item.title}`} title={`Add to ${item.title}`} onClick={() => onAdd(item)}>
      +
    </button>
  );
}

function Node({
  item,
  items,
  depth,
  selected,
  file,
  isOpen,
  flip,
  openFile,
  onAdd,
}: {
  item: Item;
  items: readonly Item[];
  depth: number;
  selected: string | null;
  file: string | null;
  isOpen: (i: Item) => boolean;
  flip: (id: string) => void;
  openFile: (entry: Item, path: string) => void;
  onAdd: (item: Item) => void;
}) {
  const kids = item.kind === 'entry' ? [] : folderChildren(items, item.id);
  const hasKids = item.kind === 'entry' ? item.files.length > 0 : kids.length > 0;
  const open = hasKids && isOpen(item);
  const stage = item.kind === 'entry' ? lifecycleOf(item) : null;
  const done = item.status !== 'open';
  const isSelected = selected === item.id;
  const pad = { '--depth': depth } as CSSProperties;
  return (
    <li role="treeitem" aria-expanded={hasKids ? open : undefined} aria-selected={isSelected}>
      <div className={`node-row${isSelected && !file ? ' selected' : ''}`} style={pad}>
        <button type="button" className="node-twist" aria-label={open ? `Fold ${item.title}` : `Unfold ${item.title}`} disabled={!hasKids} onClick={() => flip(item.id)}>
          {hasKids ? (open ? '▾' : '▸') : ''}
        </button>
        <button type="button" id={`node-${item.id}`} className={`node node-${item.kind}${done ? ' is-done' : ''}`} onClick={() => select(item.id)} onDoubleClick={() => hasKids && flip(item.id)}>
          {item.kind === 'initiative' ? (
            <span className="node-icon square" style={{ '--look-hue': lookOf(item.id).hue } as CSSProperties} aria-hidden="true" />
          ) : (
            <span className={`node-icon dot stage-${stage}`} aria-hidden="true" />
          )}
          <span className="node-title">{item.title}</span>
          {stage && <span className={`node-stage stage-${stage}`}>{LIFECYCLES.find((l) => l.stage === stage)!.title}</span>}
          {item.flag && <span className="node-flag" title={item.flag.text} aria-label="Flagged" />}
        </button>
        <AddButton item={item} onAdd={onAdd} />
      </div>
      {open && (
        <ul role="group">
          {item.kind === 'entry'
            ? item.files.map((f) => (
                <li key={f} role="treeitem" aria-selected={isSelected && file === f}>
                  <div className={`node-row${isSelected && file === f ? ' selected' : ''}`} style={{ '--depth': depth + 1 } as CSSProperties}>
                    <span className="node-twist" aria-hidden="true" />
                    <button type="button" className="node node-file" title={f} onClick={() => openFile(item, f)}>
                      <span className="node-icon file" aria-hidden="true">
                        📄
                      </span>
                      <span className="node-title">{f}</span>
                    </button>
                  </div>
                </li>
              ))
            : kids.map((k) => <Node key={k.id} item={k} items={items} depth={depth + 1} selected={selected} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onAdd={onAdd} />)}
        </ul>
      )}
    </li>
  );
}

/** The inspector for one project, initiative or entry: its header, details, what's under it, and its tasks. */
function Inspect({ item, items, now, onError, openFile }: { item: Item; items: Item[]; now: Date; onError: (m: string | null) => void; openFile: (path: string) => void }) {
  const [openTask, setOpenTask] = useState<string | null>(null);
  const stage = item.kind === 'entry' ? lifecycleOf(item) : null;
  const under = folderChildren(items, item.id);
  const tasks = childrenOf(items, item.id).filter((t) => t.kind === 'task');
  const openTasks = tasks.filter((t) => t.status === 'open');
  const closedTasks = tasks.filter((t) => t.status !== 'open');
  const hue = item.kind === 'entry' ? null : lookOf(item.id);
  return (
    <div className="inspect">
      <div className={`inspect-head${hue ? ` look look-${hue.pattern}` : ` stage-${stage}`}`} style={hue ? ({ '--look-hue': hue.hue } as CSSProperties) : undefined}>
        <div className="inspect-title">
          <span className="inspect-kind">
            {KIND_LABEL[item.kind]}
            {item.status !== 'open' ? ` · ${item.status}` : ''}
          </span>
          <h2 title={item.title}>{item.title}</h2>
        </div>
        {stage && (
          <span className={`stage-chip stage-${stage}`} title={item.lifecycle ? 'Set by you' : 'Worked out from what it has'}>
            {LIFECYCLES.find((l) => l.stage === stage)!.title}
            {item.lifecycle ? ' •' : ''}
          </span>
        )}
        <span className="row-actions">
          {item.kind === 'initiative' && (
            <button type="button" className="btn small icon-btn" title="Its entries by stage, full screen" aria-label={`Open ${item.title}’s entries by stage`} onClick={() => go({ kind: 'tab', tab: 'projects', focus: `board:${item.id}` })}>
              ⤢
            </button>
          )}
          {item.kind !== 'project' && <RevealButton item={item} onError={onError} />}
        </span>
      </div>
      <div className="inspect-meta">
        {item.kind !== 'entry' && <StageCounts items={items} id={item.id} />}
        {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, now)}</span>}
        <FlagNote item={item} />
      </div>

      {under.length > 0 && (
        <section className="inspect-section">
          <h3>Inside</h3>
          <ul className="inspect-list">
            {under.map((k) => {
              const s = k.kind === 'entry' ? lifecycleOf(k) : null;
              return (
                <li key={k.id}>
                  <button type="button" className={`inspect-child${k.status !== 'open' ? ' is-done' : ''}`} onClick={() => select(k.id)}>
                    {k.kind === 'initiative' ? (
                      <span className="node-icon square" style={{ '--look-hue': lookOf(k.id).hue } as CSSProperties} aria-hidden="true" />
                    ) : (
                      <span className={`node-icon dot stage-${s}`} aria-hidden="true" />
                    )}
                    <span className="node-title">{k.title}</span>
                    {s && <span className={`node-stage stage-${s}`}>{LIFECYCLES.find((l) => l.stage === s)!.title}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {item.status === 'open' && item.kind !== 'entry' && (
        <div className="inspect-add">
          {item.kind === 'project' ? <AddChild parent={item} onError={onError} /> : <AddChild parent={item} onError={onError} only={['entry', 'initiative']} />}
        </div>
      )}

      {item.kind !== 'project' && (
        <section className="inspect-section">
          <h3>
            Tasks <span className="count">{openTasks.length}</span>
          </h3>
          {openTasks.length > 0 && (
            <ul className="tasks">
              {openTasks.map((t) => (
                <TaskRow key={t.id} task={t} items={items} now={now} open={openTask === t.id} toggle={() => setOpenTask(openTask === t.id ? null : t.id)} onError={onError} showParent={false} />
              ))}
            </ul>
          )}
          {item.status === 'open' && <AddChild parent={item} onError={onError} only={['task']} />}
          {closedTasks.length > 0 && (
            <details className="done-list nested">
              <summary>
                Done and dropped <span className="count">{closedTasks.length}</span>
              </summary>
              <ul className="tasks">
                {closedTasks.map((t) => (
                  <TaskRow key={t.id} task={t} items={items} now={now} open={openTask === t.id} toggle={() => setOpenTask(openTask === t.id ? null : t.id)} onError={onError} showParent={false} />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      <section className="inspect-section">
        <h3>Details</h3>
        <ItemDetail item={item} items={items} onError={onError} onOpenFile={openFile} noDelete />
      </section>
    </div>
  );
}

/** Asks before deleting an item, saying what goes with it and where its tasks end up. */
function DeleteDialog({ item, items, close, done }: { item: Item; items: readonly Item[]; close: () => void; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const below = descendantsOf(items, item.id);
  const folders = below.filter((i) => i.kind !== 'task');
  const tasks = below.filter((i) => i.kind === 'task');
  // Where its tasks go: the nearest initiative above that stays, else the top level (as the server does).
  let home = items.find((i) => i.id === item.parentId);
  while (home && !canHold(home.kind, 'task')) home = items.find((i) => i.id === home!.parentId);
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const inside = [
    ...(folders.length > 0 ? [count(folders.length, 'initiative or entry', 'initiatives and entries')] : []),
    ...(item.files.length > 0 ? [count(item.files.length, 'file')] : []),
  ];
  const confirm = async () => {
    setBusy(true);
    try {
      await api.deleteItem(item.id);
      done();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="overlay" onClick={close}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
      >
        <h2 id="delete-title">Delete {item.title}?</h2>
        {item.kind === 'task' ? (
          <p>It’s gone for good.</p>
        ) : (
          <>
            <p>
              Its folder goes to <code>.trash</code> in the projects folder{inside.length > 0 ? `, with everything in it (${inside.join(', ')})` : ''}. You can get it back from
              there.
            </p>
            {tasks.length > 0 && (
              <p className="muted small">
                Its {count(tasks.length, 'task')} move{tasks.length === 1 ? 's' : ''} {home ? `to ${home.title}` : 'to the Tasks tab'}.
              </p>
            )}
          </>
        )}
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" autoFocus onClick={close}>
            Keep it
          </button>
          <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm()}>
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One file from an entry's folder, as text. */
function FileView({ item, path, close }: { item: Item; path: string; close: () => void }) {
  const [file, setFile] = useState<{ text: string; binary: boolean; size: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read again whenever the entry changes (the folder is watched, so an edit shows here).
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

