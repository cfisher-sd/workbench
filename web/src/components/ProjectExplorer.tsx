import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type HTMLAttributes, type RefObject, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { byFolder, canHold, canMoveInto, childrenOf, descendantsOf, dueLabel, lifecycleOf, LIFECYCLES, pathOf, type Item } from '../../../shared/items.ts';
import { hasOwnChat, ownChat, type Session } from '../../../shared/agents.ts';
import { chatLights, LIGHT_LABEL, type ChatLight } from '../../../shared/chatLights.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { useNow } from '../useNow.ts';
import { AddChild, LOOSE, NewItemDialog, StageCounts } from '../views/ProjectsView.tsx';
import { AgentPane } from './AgentPane.tsx';
import { FlagNote } from './FlagNote.tsx';
import { ItemIcon } from './ItemIcon.tsx';
import { DescriptionField, ItemDetail } from './ItemDetail.tsx';
import { TaskList } from './TaskList.tsx';
import { TaskRow } from './TaskRow.tsx';

/** Selecting an item shows it in the inspector, and puts it in the address (so the breadcrumbs follow). */
function select(id: string) {
  go({ kind: 'tab', tab: 'projects', focus: id });
}

/**
 * What a folder item holds, as the explorer lists it: sub-initiatives by folder name, then threads in
 * the order you put them (their `order:` on disk), so nothing jumps.
 */
function folderChildren(items: readonly Item[], parentId: string | null): Item[] {
  const kids = childrenOf(items, parentId);
  return [...kids.filter((k) => k.kind === 'initiative').sort(byFolder), ...kids.filter((k) => k.kind === 'thread')];
}

/** Where a drop lands: into a row (the project or an initiative), or just before or after a thread. */
type DropAt = 'into' | 'before' | 'after';

/**
 * Dragging in the explorer: an initiative or thread dropped onto what can hold it moves it there; a
 * thread dropped on the top or bottom half of another thread goes just before or after it (moving under
 * that one's parent if need be).
 */
interface Drag {
  /** What's being dragged, and where it would land (only somewhere that can take it). */
  item: Item | null;
  over: { id: string; at: DropAt } | null;
  rowProps: (target: Item) => HTMLAttributes<HTMLDivElement>;
  handleProps: (item: Item) => HTMLAttributes<HTMLDivElement>;
}

function useDrag(items: readonly Item[], onInto: (into: Item) => void, onError: (m: string | null) => void): Drag {
  const [item, setItem] = useState<Item | null>(null);
  const [over, setOver] = useState<{ id: string; at: DropAt } | null>(null);
  const landing = (target: Item, e: DragEvent<HTMLDivElement>): DropAt | null => {
    if (!item) return null;
    if (item.kind === 'thread' && target.kind === 'thread') {
      if (target.id === item.id) return null;
      const box = e.currentTarget.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2 ? 'before' : 'after';
    }
    return canMoveInto(items, item, target) ? 'into' : null;
  };
  const stop = () => {
    setItem(null);
    setOver(null);
  };
  return {
    item,
    over,
    handleProps: (it) =>
      it.kind === 'initiative' || it.kind === 'thread'
        ? {
            draggable: true,
            onDragStart: (e) => {
              e.stopPropagation();
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', it.title);
              setItem(it);
            },
            onDragEnd: stop,
          }
        : {},
    rowProps: (target) => ({
      onDragOver: (e) => {
        const at = landing(target, e);
        if (!at) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (over?.id !== target.id || over.at !== at) setOver({ id: target.id, at });
      },
      onDragLeave: (e) => {
        const to = e.relatedTarget;
        if (over?.id === target.id && !(to instanceof Element && e.currentTarget.contains(to))) setOver(null);
      },
      onDrop: (e) => {
        e.preventDefault();
        const moving = item;
        const at = landing(target, e);
        stop();
        if (!moving || !at) return;
        const done = at === 'into' ? api.updateItem(moving.id, { parentId: target.id }).then(() => onInto(target)) : api.placeItem(moving.id, target.id, at === 'after');
        done.then(
          () => onError(null),
          (err: Error) => onError(err.message),
        );
      },
    }),
  };
}

/** The class a row gets while something would land on it. */
function dropClass(drag: Drag, id: string): string {
  return drag.over?.id === id ? ` drop-${drag.over.at}` : '';
}

/**
 * A project as two panels: on the left an explorer laid out like its folder (initiatives, their
 * sub-initiatives and threads, each thread's files); on the right an inspector showing whatever you
 * selected. `selected` null is the project itself (or, outside any project, nothing).
 */
export function ProjectExplorer({ project, selected, items, sessions }: { project: Item | null; selected: Item | null; items: Item[]; sessions: readonly Session[] }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  // Initiatives start open and threads folded; this holds the ones you flipped.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  // The file open in the inspector, and the thread it's in: it shows only while that thread is selected.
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

  const isOpen = (i: Item) => (i.kind === 'thread') === flipped.has(i.id);
  const flip = (id: string) =>
    setFlipped((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const openFile = (thread: Item, path: string) => {
    setOpened({ id: thread.id, path });
    if (selected?.id !== thread.id) select(thread.id);
  };

  const drag = useDrag(
    items,
    // What took it unfolds, so you see where it went.
    (into) =>
      setFlipped((cur) => {
        const next = new Set(cur);
        next.delete(into.id);
        return next;
      }),
    setError,
  );

  const lights = useMemo(() => chatLights(items, sessions), [items, sessions]);

  const top = folderChildren(items, project?.id ?? null).filter((i) => project !== null || i.kind === 'initiative');
  // A thread or initiative gets a third panel, its agent: the inspector then has a width of its own.
  const agentFor = shown && hasOwnChat(shown.kind) ? shown : null;
  const layout = useRef<HTMLDivElement>(null);
  const total = useWidth(layout);
  let exMax = 0;
  let insMax = 0;
  const ex = useSplit(layout, 'workbench.explorerWidth', SPLIT_DEFAULT, SPLIT_MIN, () => 0, () => exMax);
  const ins = useSplit(layout, 'workbench.inspectorWidth', INSPECTOR_DEFAULT, INSPECTOR_MIN, () => exW + GUTTER, () => insMax);
  exMax = Math.max(SPLIT_MIN, total - GUTTER - (agentFor ? Math.max(INSPECTOR_MIN, Math.min(ins.width, total)) + GUTTER + AGENT_MIN : 320));
  const exW = Math.min(ex.width, exMax);
  insMax = Math.max(INSPECTOR_MIN, total - exW - 2 * GUTTER - AGENT_MIN);
  const insW = Math.min(ins.width, insMax);
  const columns = agentFor ? `${exW}px ${GUTTER}px ${insW}px ${GUTTER}px minmax(0, 1fr)` : `${exW}px ${GUTTER}px minmax(0, 1fr)`;

  return (
    <div className="explorer-layout" ref={layout} style={{ gridTemplateColumns: columns }}>
      <div className="pane">
        <nav className="explorer pane-body" aria-label="Project explorer">
          <ul className={`tree${drag.item ? ' dragging' : ''}`} role="tree">
            {project && (
              <li role="treeitem" aria-selected={shown?.id === project.id}>
                <div className={`node-row node-project-row${shown?.id === project.id && !file ? ' selected' : ''}${dropClass(drag, project.id)}`} {...drag.rowProps(project)}>
                  <button type="button" id={`node-${project.id}`} className="node node-project" onClick={() => select(project.id)}>
                    <ItemIcon item={project} />
                    <span className="node-title">{project.title}</span>
                  </button>
                  <RowActions item={project} onAdd={setAdding} onError={setError} />
                </div>
              </li>
            )}
            {top.map((i) => (
              <Node key={i.id} item={i} items={items} depth={project ? 1 : 0} selected={shown?.id ?? null} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onAdd={setAdding} onError={setError} drag={drag} lights={lights} />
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
        aria-valuenow={exW}
        aria-valuemin={SPLIT_MIN}
        aria-valuemax={exMax}
        tabIndex={0}
        title="Drag to resize; double-click to reset"
        onPointerDown={ex.onPointerDown}
        onKeyDown={ex.onKeyDown(exW)}
        onDoubleClick={ex.reset}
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
      {agentFor && (
        <>
          <div
            className="splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="Inspector width"
            aria-valuenow={insW}
            aria-valuemin={INSPECTOR_MIN}
            aria-valuemax={insMax}
            tabIndex={0}
            title="Drag to resize; double-click to reset"
            onPointerDown={ins.onPointerDown}
            onKeyDown={ins.onKeyDown(insW)}
            onDoubleClick={ins.reset}
          />
          <AgentPane key={agentFor.id} item={agentFor} chat={ownChat(sessions, agentFor.id)} />
        </>
      )}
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

const GUTTER = 14;
const SPLIT_MIN = 200;
const SPLIT_DEFAULT = 320;
const INSPECTOR_MIN = 280;
const INSPECTOR_DEFAULT = 420;
/** The agent panel's least width: a terminal needs room. */
const AGENT_MIN = 360;

/** An element's width, kept current as the window changes. */
function useWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [w, setW] = useState(1400);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/**
 * A panel's width, set by dragging (or arrowing) the divider after it and kept between visits. `start`
 * is where the panel begins inside the layout; `max` its widest now (both read when you drag). The
 * caller clamps what it draws.
 */
function useSplit(layout: RefObject<HTMLDivElement | null>, key: string, def: number, min: number, start: () => number, max: () => number) {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min ? saved : def;
  });
  const set = (w: number) => {
    const next = Math.round(Math.min(max(), Math.max(min, w)));
    setWidth(next);
    localStorage.setItem(key, String(next));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const left = (layout.current?.getBoundingClientRect().left ?? 0) + start();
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
  /** Arrow keys from the width as drawn. */
  const onKeyDown = (drawn: number) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') set(drawn - step);
    else if (e.key === 'ArrowRight') set(drawn + step);
    else if (e.key === 'Home') set(min);
    else if (e.key === 'End') set(max());
    else return;
    e.preventDefault();
  };
  const reset = () => set(def);
  return { width, onPointerDown, onKeyDown, reset };
}

/**
 * What a row's chat is doing: red (pulsing) when it needs you, green when it's finished its turn,
 * brass (breathing) while it works, grey at the prompt, a hollow ring when it isn't running. `inside`:
 * the most pressing chat under a folded row, drawn as a ring.
 */
function ChatDot({ light, inside }: { light: ChatLight; inside?: boolean }) {
  const label = inside ? `Inside: ${LIGHT_LABEL[light].replace(/^Its chat/, 'a chat')}` : LIGHT_LABEL[light];
  return <span className={`chat-dot light-${light}${inside ? ' inside' : ''}`} role="img" aria-label={label} title={label} />;
}

/**
 * A row's buttons, shown on hover over its right end (so its lights line up whether it has them or not):
 * + adds a child in a dialog (not for what can't hold one, or is finished); 📂 opens its folder in Finder.
 */
function RowActions({ item, onAdd, onError }: { item: Item; onAdd: (item: Item) => void; onError: (m: string | null) => void }) {
  const canAdd = item.status === 'open' && (['initiative', 'thread'] as const).some((k) => canHold(item.kind, k));
  return (
    <span className="node-actions">
      {canAdd && (
        <button type="button" className="node-add" aria-label={`Add to ${item.title}`} title={`Add to ${item.title}`} onClick={() => onAdd(item)}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      )}
      {item.path && (
        <button
          type="button"
          className="node-add"
          aria-label={`Open ${item.title}’s folder`}
          title={`Open its folder in Finder: ${item.path}`}
          onClick={() => api.revealItem(item.id).then(() => onError(null), (e: Error) => onError(e.message))}
        >
          <span className="node-add-icon">📂</span>
        </button>
      )}
    </span>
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
  onError,
  drag,
  lights,
}: {
  item: Item;
  items: readonly Item[];
  depth: number;
  selected: string | null;
  file: string | null;
  isOpen: (i: Item) => boolean;
  flip: (id: string) => void;
  openFile: (thread: Item, path: string) => void;
  onAdd: (item: Item) => void;
  onError: (m: string | null) => void;
  drag: Drag;
  lights: ReturnType<typeof chatLights>;
}) {
  const kids = item.kind === 'thread' ? [] : folderChildren(items, item.id);
  const hasKids = item.kind === 'thread' ? item.files.length > 0 : kids.length > 0;
  const open = hasKids && isOpen(item);
  const stage = item.kind === 'thread' ? lifecycleOf(item) : null;
  const done = item.status !== 'open';
  const isSelected = selected === item.id;
  const pad = { '--depth': depth } as CSSProperties;
  return (
    <li role="treeitem" aria-expanded={hasKids ? open : undefined} aria-selected={isSelected}>
      <div
        className={`node-row${isSelected && !file ? ' selected' : ''}${dropClass(drag, item.id)}${drag.item?.id === item.id ? ' drag-source' : ''}`}
        style={pad}
        {...drag.rowProps(item)}
        {...drag.handleProps(item)}
      >
        <button type="button" className="node-twist" aria-label={open ? `Fold ${item.title}` : `Unfold ${item.title}`} disabled={!hasKids} onClick={() => flip(item.id)}>
          {hasKids ? (open ? '▾' : '▸') : ''}
        </button>
        <button type="button" id={`node-${item.id}`} className={`node node-${item.kind}${done ? ' is-done' : ''}`} onClick={() => select(item.id)} onDoubleClick={() => hasKids && flip(item.id)}
          title={stage ? `${item.title} · ${LIFECYCLES.find((l) => l.stage === stage)!.title}` : undefined}
        >
          <ItemIcon item={item} />
          <span className="node-title">{item.title}</span>
          {stage && <span className="visually-hidden">, {LIFECYCLES.find((l) => l.stage === stage)!.title}</span>}
          {!open && lights.within.has(item.id) && <ChatDot light={lights.within.get(item.id)!} inside />}
          {lights.own.has(item.id) && <ChatDot light={lights.own.get(item.id)!} />}
          {item.flag && <span className="node-flag" title={item.flag.text} aria-label="Flagged" />}
        </button>
        <RowActions item={item} onAdd={onAdd} onError={onError} />
      </div>
      {open && (
        <ul role="group">
          {item.kind === 'thread'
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
            : kids.map((k) => <Node key={k.id} item={k} items={items} depth={depth + 1} selected={selected} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onAdd={onAdd} onError={onError} drag={drag} lights={lights} />)}
        </ul>
      )}
    </li>
  );
}

/** The inspector for one project, initiative or thread: its header, details, what's under it, and its tasks. */
function Inspect({ item, items, now, onError, openFile }: { item: Item; items: Item[]; now: Date; onError: (m: string | null) => void; openFile: (path: string) => void }) {
  const [openTask, setOpenTask] = useState<string | null>(null);
  const stage = item.kind === 'thread' ? lifecycleOf(item) : null;
  const under = folderChildren(items, item.id);
  const tasks = childrenOf(items, item.id).filter((t) => t.kind === 'task');
  const openTasks = tasks.filter((t) => t.status === 'open');
  const closedTasks = tasks.filter((t) => t.status !== 'open');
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

      <section className="inspect-section">
        <DescriptionField item={item} onError={onError} rows={item.kind === 'task' ? 3 : 6} />
      </section>

      <TaskList item={item} onError={onError} />

      {under.length > 0 && (
        <section className="inspect-section">
          <h3>Inside</h3>
          <ul className="inspect-list">
            {under.map((k) => {
              const s = k.kind === 'thread' ? lifecycleOf(k) : null;
              return (
                <li key={k.id}>
                  <button type="button" className={`inspect-child${k.status !== 'open' ? ' is-done' : ''}`} onClick={() => select(k.id)}>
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
          {item.kind === 'project' ? <AddChild parent={item} onError={onError} /> : <AddChild parent={item} onError={onError} only={['thread', 'initiative']} />}
        </div>
      )}

      {/* Tasks from the database (dated, Jira-linked): made on the Tasks tab now, shown where they are. */}
      {item.kind !== 'project' && tasks.length > 0 && (
        <section className="inspect-section">
          <h3 title="Tasks with dates, Jira tickets and links, from the Tasks tab">
            Tracked tasks <span className="count">{openTasks.length}</span>
          </h3>
          {openTasks.length > 0 && (
            <ul className="tasks">
              {openTasks.map((t) => (
                <TaskRow key={t.id} task={t} items={items} now={now} open={openTask === t.id} toggle={() => setOpenTask(openTask === t.id ? null : t.id)} onError={onError} showParent={false} />
              ))}
            </ul>
          )}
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
        <ItemDetail item={item} items={items} onError={onError} onOpenFile={openFile} noDelete inspector />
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
    ...(folders.length > 0 ? [count(folders.length, 'initiative or thread', 'initiatives and threads')] : []),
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

/** One file from a thread's folder, as text. */
function FileView({ item, path, close }: { item: Item; path: string; close: () => void }) {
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

