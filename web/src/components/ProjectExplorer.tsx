import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { canHold, isWorkItem, pathOf, stageOf, STAGE_TITLES, workItemsOf, type Item } from '../../../shared/items.ts';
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
import { DeleteDialog, NewItemDialog } from './ItemDialogs.tsx';

/**
 * A project as two panels: on the left an explorer laid out like its folder (initiatives, their
 * sub-initiatives and threads, each thread's files); on the right an inspector showing whatever you
 * selected. `selected` null is the project itself (or, outside any project, nothing).
 */
export function ProjectExplorer({ project, selected, items, sessions, repos }: { project: Item | null; selected: Item | null; items: Item[]; sessions: readonly Session[]; repos: readonly Repo[] }) {
  const [error, setError] = useState<string | null>(null);
  // Initiatives start open and threads folded; this holds the ones you flipped.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  // The file open in the inspector, and the thread it's in: it shows only while that thread is selected.
  const [opened, setOpened] = useState<{ id: string; path: string } | null>(null);
  // The item a child is being added to, in the dialog.
  const [adding, setAdding] = useState<Item | null>(null);
  // The item about to be deleted, in the dialog.
  const [deleting, setDeleting] = useState<Item | null>(null);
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
        <nav className="explorer pane-body" aria-label="Project explorer">
          <ul className={`tree${drag.item ? ' dragging' : ''}`} role="tree">
            {project && (
              <li role="treeitem" aria-selected={shown?.id === project.id}>
                <div
                  className={`node-row node-project-row${shown?.id === project.id && !file ? ' selected' : ''}${dropClass(drag, project.id)}`}
                  {...drag.rowProps(project)}
                >
                  <button type="button" id={`node-${project.id}`} className="node node-project" onClick={() => showItem(project.id)}>
                    <span className="node-title">{project.title}</span>
                    <RowStatus item={project} items={items} />
                  </button>
                  <RowActions item={project} onAdd={setAdding} onError={setError} />
                </div>
              </li>
            )}
            {top.map((i) => (
              <Node key={i.id} item={i} items={items} depth={project ? 1 : 0} selected={shown?.kind === 'task' ? shown.parentId : (shown?.id ?? null)} file={file} isOpen={isOpen} flip={flip} openFile={openFile} onAdd={setAdding} onError={setError} drag={drag} lights={lights} />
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
              shown.kind === 'task' ? (
                <WorkInspector key={shown.id} item={shown} thread={items.find((i) => i.id === shown.parentId) ?? null} session={workSession(sessions, shown.id)} onError={setError} />
              ) : (
                <Inspector key={shown.id} item={shown} items={items} sessions={sessions} onError={setError} openFile={(p) => setOpened({ id: shown.id, path: p })} />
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
            <WorkAgentPane key={agentFor.id} item={agentFor} session={workSession(sessions, agentFor.id)} repos={repos} />
          ) : (
            <AgentPane key={agentFor.id} item={agentFor} chat={ownChat(sessions, agentFor.id)} />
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

/**
 * What a row's chat is doing: red (pulsing) when it needs you, green when it's finished its turn,
 * brass (breathing) while it works, grey at the prompt, a hollow ring when it isn't running. `inside`:
 * the most pressing chat under a folded row, drawn as a ring.
 */
/** What's left on a row: its open tasks (in tasks.md) and its open work items (tickets not done). */
function RowStatus({ item, items }: { item: Item; items: readonly Item[] }) {
  const tasks = item.taskList.filter((t) => !t.done).length;
  const work = workItemsOf(items, item.id).filter((w) => w.status === 'open').length;
  if (tasks === 0 && work === 0) return null;
  return (
    <span className="row-status">
      {tasks > 0 && (
        <span className="row-stat stat-tasks" title={`${tasks} open task${tasks === 1 ? '' : 's'}`} aria-label={`${tasks} open task${tasks === 1 ? '' : 's'}`}>
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
          {tasks}
        </span>
      )}
      {work > 0 && (
        <span className="row-stat stat-work" title={`${work} ticket${work === 1 ? '' : 's'} not done`} aria-label={`${work} ticket${work === 1 ? '' : 's'} not done`}>
          <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L3.6 17.1a1.8 1.8 0 0 0 2.5 2.5l5.7-5.7a4 4 0 0 0 5.1-5.4l-2.5 2.5-2.4-.6-.6-2.4Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          </svg>
          {work}
        </span>
      )}
    </span>
  );
}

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
          onClick={() => reportTo(onError)(api.revealItem(item.id))}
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
  const stage = item.kind === 'project' ? null : stageOf(item);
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
          {hasKids && <span className={`chevron${open ? ' open' : ''}`} aria-hidden="true" />}
        </button>
        <button type="button" id={`node-${item.id}`} className={`node node-${item.kind}${done ? ' is-done' : ''}`} onClick={() => showItem(item.id)} onDoubleClick={() => hasKids && flip(item.id)}
          title={stage ? `${item.title} · ${STAGE_TITLES[stage]}` : undefined}
        >
          <span className="node-title">{item.title}</span>
          {stage && <span className="visually-hidden">, {STAGE_TITLES[stage]}</span>}
          <RowStatus item={item} items={items} />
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

