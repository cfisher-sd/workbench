import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { canHold, descendantsOf, isWorkItem, pathOf, stageOf, STAGE_TITLES, workItemsOf, type Item } from '../../../shared/items.ts';
import { WorkInspector } from './WorkInspector.tsx';
import { hasOwnChat, ownChat, workSession, type Repo, type Session } from '../../../shared/agents.ts';
import { chatLights, LIGHT_LABEL, type ChatLight } from '../../../shared/chatLights.ts';
import { folderChildren, LOOSE } from '../../../shared/projects.ts';
import { api } from '../api.ts';
import { go, showItem } from '../route.ts';
import { reportTo } from '../useAction.ts';
import { useSplit, useWidth } from '../useSplit.ts';
import { AgentPane, WorkAgentPane } from './AgentPane.tsx';
import { dropClass, useDrag, type Drag } from './explorerDrag.ts';
import { HistoryPanel } from './HistoryPanel.tsx';
import { FileView, Inspector } from './Inspector.tsx';
import { DeleteDialog, NewItemDialog, RenameDialog } from './ItemDialogs.tsx';
import { RowMenu, type MenuEntry } from './RowMenu.tsx';
import { EnvironmentInspector } from './EnvironmentInspector.tsx';
import { QueueInspector } from './WorkQueue.tsx';

/**
 * A project as two panels: on the left an explorer laid out like its folder (initiatives, their
 * sub-initiatives and threads, each thread's files); on the right an inspector showing whatever you
 * selected. `selected` null is the project itself (or, outside any project, nothing).
 */
export function ProjectExplorer({ project, selected, items, sessions, repos, queueOpen = false }: { project: Item | null; selected: Item | null; items: Item[]; sessions: readonly Session[]; repos: readonly Repo[]; queueOpen?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  // Initiatives start open and threads folded; this holds the ones you flipped.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  // The file open in the inspector, and the thread it's in: it shows only while that thread is selected.
  const [opened, setOpened] = useState<{ id: string; path: string } | null>(null);
  // The item a child is being added to, in the dialog.
  const [adding, setAdding] = useState<Item | null>(null);
  // The item about to be deleted, in the dialog.
  const [deleting, setDeleting] = useState<Item | null>(null);
  // The item being renamed, in the dialog.
  const [renaming, setRenaming] = useState<Item | null>(null);
  // A row's right-click menu: the row and where it was opened.
  // `blank`: opened on the explorer's empty space, so it's about the project as a whole.
  const [menu, setMenu] = useState<{ item: Item; x: number; y: number; blank?: boolean } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  // The History tab under the inspector: open or not, kept across visits.
  const [history, setHistory] = useState(() => localStorage.getItem('workbench.historyOpen') === '1');
  const flipHistory = () => {
    localStorage.setItem('workbench.historyOpen', history ? '0' : '1');
    setHistory(!history);
  };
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
    if (selected?.id !== thread.id) showItem(thread.id);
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
  // One of the project's environments, open in the inspector in place of the project's own.
  const [envOpen, setEnvOpen] = useState<{ projectId: string; envId: string } | null>(null);
  // The project's work queue opens by its route (the crumb bar's Work queue button); it replaces an open environment.
  useEffect(() => {
    if (queueOpen) setEnvOpen(null);
  }, [queueOpen]);

  const top = folderChildren(items, project?.id ?? null).filter((i) => project !== null || i.kind === 'initiative');
  // A thread or initiative gets a third panel, its agent: the inspector then has a width of its own.
  // A thread or initiative has its chat beside it; a work item, its own agent.
  const agentFor = shown && (hasOwnChat(shown.kind) || isWorkItem(items, shown)) ? shown : null;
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
        <nav
          className="explorer pane-body"
          aria-label="Project explorer"
          onContextMenu={(e) => {
            // A row's own menu has already opened; this is for the space around and below the rows.
            if (e.defaultPrevented || !project) return;
            e.preventDefault();
            setMenu({ item: project, x: e.clientX, y: e.clientY, blank: true });
          }}
        >
          <ul className={`tree${drag.item ? ' dragging' : ''}`} role="tree">
            {top.map((i) => (
              <Node key={i.id} item={i} items={items} depth={0} selected={shown?.kind === 'task' ? shown.parentId : (shown?.id ?? null)} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onMenu={(item, x, y) => setMenu({ item, x, y })} menuOn={menu?.item.id ?? null} drag={drag} lights={lights} />
            ))}
            {top.length === 0 && (
              <li className="muted small tree-empty">
                {project ? (
                  project.status === 'open' ? (
                    <button type="button" className="link-btn" onClick={() => setAdding(project)}>
                      + New thread
                    </button>
                  ) : (
                    'Nothing in it.'
                  )
                ) : (
                  'No initiatives outside a project.'
                )}
              </li>
            )}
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
              shown.kind === 'task' ? (
                <WorkInspector key={shown.id} item={shown} items={items} thread={items.find((i) => i.id === shown.parentId) ?? null} session={workSession(sessions, shown.id)} repos={repos} onError={setError} />
              ) : shown.kind === 'project' && queueOpen ? (
                <QueueInspector project={shown} items={items} sessions={sessions} repos={repos} back={() => showItem(shown.id)} openEnv={(envId) => {
                  setEnvOpen({ projectId: shown.id, envId });
                  showItem(shown.id);
                }} />
              ) : shown.kind === 'project' && envOpen?.projectId === shown.id ? (
                <EnvironmentInspector key={envOpen.envId} project={shown} envId={envOpen.envId} sessions={sessions} back={() => setEnvOpen(null)} />
              ) : (
                <Inspector key={shown.id} item={shown} items={items} sessions={sessions} repos={repos} onError={setError} openFile={(p) => setOpened({ id: shown.id, path: p })} openEnv={(envId) => setEnvOpen({ projectId: shown.id, envId })} />
              )
            )
          ) : (
            <p className="muted">Initiatives outside any project (from Jira, say). Select one to see it; move it into a project from its details.</p>
          )}
        </section>
        {history && shown && <HistoryPanel item={shown} />}
        <div className="pane-foot">
          <span className="foot-tabs">
            <span aria-hidden="true">Inspector</span>
            {shown && (
              <button type="button" className={`foot-tab${history ? ' active' : ''}`} aria-expanded={history} onClick={flipHistory} title={history ? 'Hide its history' : 'Show its history'}>
                <span className={`chevron up${history ? ' open' : ''}`} aria-hidden="true" />
                History
              </button>
            )}
          </span>
          {shown && !file && (
            <span className="foot-actions">
              {shown.status !== 'open' && (
                <button type="button" className="btn small" onClick={() => void reportTo(setError)(api.updateItem(shown.id, { status: 'open' }))}>
                  Reopen
                </button>
              )}
              <button type="button" className="btn small danger-quiet" title={`Delete ${shown.title}`} onClick={() => setDeleting(shown)}>
                Delete
              </button>
            </span>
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
          {agentFor.kind === 'task' ? (
            <WorkAgentPane key={agentFor.id} item={agentFor} session={workSession(sessions, agentFor.id)} sessions={sessions} repos={repos} project={project ?? null} />
          ) : (
            <AgentPane key={agentFor.id} item={agentFor} chat={ownChat(sessions, agentFor.id)} code={(project && repos.find((r) => r.projectId === project.id)?.name) ?? null} />
          )}
        </>
      )}
      {deleting && (
        <DeleteDialog
          item={deleting}
          items={items}
          close={() => setDeleting(null)}
          done={() => {
            const parent = deleting.parentId;
            const wasShown = shown?.id === deleting.id || descendantsOf(items, deleting.id).some((d) => d.id === shown?.id);
            setDeleting(null);
            // If what you were looking at went with it, up to what held it; a project goes back to the list.
            if (wasShown) go({ kind: 'tab', tab: 'projects', focus: deleting.kind === 'project' ? undefined : (parent ?? LOOSE) });
          }}
        />
      )}
      {renaming && <RenameDialog item={renaming} close={() => setRenaming(null)} />}
      {menu && <RowMenu x={menu.x} y={menu.y} label={`${menu.item.title}: actions`} entries={(menu.blank ? blankMenu : rowMenu)(menu.item, { add: setAdding, rename: setRenaming, remove: setDeleting, onError: setError })} close={closeMenu} />}
      {adding && (
        <NewItemDialog
          parent={adding}
          close={() => setAdding(null)}
          made={(made) => {
            setAdding(null);
            showItem(made.id);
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

/** What's left on a row, as small counts at its right end: open tasks (grey) and tickets not done (green). */
function RowBadges({ item, items }: { item: Item; items: readonly Item[] }) {
  const tasks = item.taskList.filter((t) => !t.done).length;
  const work = workItemsOf(items, item.id).filter((w) => w.status === 'open').length;
  if (!tasks && !work) return null;
  const taskLabel = `${tasks} open task${tasks === 1 ? '' : 's'}`;
  const workLabel = `${work} ticket${work === 1 ? '' : 's'} not done`;
  return (
    <span className="row-badges">
      {tasks > 0 && (
        <span className="badge badge-tasks" title={taskLabel} aria-label={taskLabel}>
          {tasks}
        </span>
      )}
      {work > 0 && (
        <span className="badge badge-work" title={workLabel} aria-label={workLabel}>
          {work}
        </span>
      )}
    </span>
  );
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
 * A row's right-click menu: add a thread inside (not for what can't hold one, or is finished), open its
 * folder in Finder, rename, delete.
 */
/** The menu on the explorer's empty space: a new thread at the project's top level, or its folder. */
function blankMenu(project: Item, on: { add: (i: Item) => void; onError: (m: string | null) => void }): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (project.status === 'open') entries.push({ label: 'New thread…', run: () => on.add(project) });
  if (project.path) entries.push({ label: 'Open project in Finder', run: () => void reportTo(on.onError)(api.revealItem(project.id)) });
  return entries;
}

function rowMenu(item: Item, on: { add: (i: Item) => void; rename: (i: Item) => void; remove: (i: Item) => void; onError: (m: string | null) => void }): MenuEntry[] {
  const canAdd = item.status === 'open' && (['initiative', 'thread'] as const).some((k) => canHold(item.kind, k));
  const entries: MenuEntry[] = [];
  if (canAdd) entries.push({ label: 'New thread inside…', run: () => on.add(item) });
  if (item.path) entries.push({ label: 'Open in Finder', run: () => void reportTo(on.onError)(api.revealItem(item.id)) });
  if (entries.length) entries.push('divider');
  entries.push({ label: 'Rename…', run: () => on.rename(item) }, { label: 'Delete…', run: () => on.remove(item), danger: true });
  return entries;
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
  onMenu,
  menuOn,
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
  onMenu: (item: Item, x: number, y: number) => void;
  menuOn: string | null;
  drag: Drag;
  lights: ReturnType<typeof chatLights>;
}) {
  const kids = item.kind === 'thread' ? [] : folderChildren(items, item.id);
  const hasKids = item.kind === 'thread' ? item.files.length > 0 : kids.length > 0;
  const open = hasKids && isOpen(item);
  const stage = item.kind === 'project' ? null : stageOf(item);
  const done = item.status !== 'open';
  const isSelected = selected === item.id;
  const pad = { '--depth': depth } as CSSProperties;
  return (
    <li role="treeitem" aria-expanded={hasKids ? open : undefined} aria-selected={isSelected}>
      <div
        className={`node-row${isSelected && !file ? ' selected' : ''}${menuOn === item.id ? ' menu-on' : ''}${dropClass(drag, item.id)}${drag.item?.id === item.id ? ' drag-source' : ''}`}
        style={pad}
        onContextMenu={(e) => {
          e.preventDefault();
          // From the keyboard (the menu key, Shift+F10) there's no pointer: open it under the row.
          const r = e.currentTarget.getBoundingClientRect();
          onMenu(item, e.clientX || r.left + 24, e.clientY || r.bottom);
        }}
        {...drag.rowProps(item)}
        {...drag.handleProps(item)}
      >
        <button type="button" className="node-twist" aria-label={open ? `Fold ${item.title}` : `Unfold ${item.title}`} disabled={!hasKids} onClick={() => flip(item.id)}>
          {hasKids && <span className={`chevron${open ? ' open' : ''}`} aria-hidden="true" />}
        </button>
        <button type="button" id={`node-${item.id}`} className={`node node-${item.kind}${done ? ' is-done' : ''}`} onClick={() => showItem(item.id)} onDoubleClick={() => hasKids && flip(item.id)}
          title={stage ? `${item.title} · ${STAGE_TITLES[stage]}` : undefined}
        >
          <span className="node-title">{item.title}</span>
          {stage && <span className="visually-hidden">, {STAGE_TITLES[stage]}</span>}
          <RowBadges item={item} items={items} />
          {!open && lights.within.has(item.id) && <ChatDot light={lights.within.get(item.id)!} inside />}
          {lights.own.has(item.id) && <ChatDot light={lights.own.get(item.id)!} />}
          {item.flag && <span className="node-flag" title={item.flag.text} aria-label="Flagged" />}
        </button>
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
            : kids.map((k) => <Node key={k.id} item={k} items={items} depth={depth + 1} selected={selected} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onMenu={onMenu} menuOn={menuOn} drag={drag} lights={lights} />)}
        </ul>
      )}
    </li>
  );
}

