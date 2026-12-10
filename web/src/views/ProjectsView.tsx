import { useEffect, useState, type CSSProperties, type FormEvent, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { lookOf } from '../../../shared/look.ts';
import { canHold, childrenOf, descendantsOf, dueLabel, initiativeOrder, lifecycleOf, LIFECYCLES, pathOf, type Item, type ItemKind } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { FlagNote } from '../components/FlagNote.tsx';
import { InitiativeBoard } from '../components/InitiativeBoard.tsx';
import { go } from '../route.ts';
import { ItemDetail } from '../components/ItemDetail.tsx';
import { LinkChips } from '../components/LinkChips.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { useNow } from '../useNow.ts';

/** An item's own header colour and pattern (see shared/look.ts). */
export function look(id: string, className: string): { className: string; style: CSSProperties } {
  const { hue, pattern } = lookOf(id);
  return { className: `${className} look look-${pattern}`, style: { '--look-hue': hue } as CSSProperties };
}

const IMPORTANCE: Record<number, string> = { 3: 'high', 2: 'medium', 1: 'low' };

/** The project an item is in (itself, for a project), or null. */
function projectOf(items: readonly Item[], id: string): Item | null {
  const self = items.find((i) => i.id === id);
  if (self?.kind === 'project') return self;
  return pathOf(items, id).find((p) => p.kind === 'project') ?? null;
}

/** Where Projects is: the list, one project (or the initiatives outside any) full screen, or an initiative full screen. */
export type ProjectsPlace = { view: 'list' } | { view: 'project'; project: Item | null; target: string | null } | { view: 'initiative'; item: Item };

/** What a Projects focus names: `board:<initiative>`, `loose`, a project, or any item in one (shown in its project, in view). */
export function projectsPlace(items: readonly Item[], focus: string | undefined): ProjectsPlace {
  if (!focus) return { view: 'list' };
  if (focus.startsWith('board:')) {
    const item = items.find((i) => i.id === focus.slice(6) && i.kind === 'initiative');
    return item ? { view: 'initiative', item } : { view: 'list' };
  }
  if (focus === LOOSE) return { view: 'project', project: null, target: null };
  const item = items.find((i) => i.id === focus);
  if (!item) return { view: 'list' };
  const project = projectOf(items, focus);
  return { view: 'project', project, target: item.kind === 'project' ? null : item.id };
}

/** The focus for initiatives outside any project. */
export const LOOSE = 'loose';

/** Where an item's project is shown: its project, or the initiatives outside any. */
export function projectFocus(items: readonly Item[], id: string): string {
  return projectOf(items, id)?.id ?? LOOSE;
}

/**
 * Projects: a panel each (each one a folder in the projects folder), and a dashed + panel that makes a
 * new one. Pressing a panel opens the project full screen, its initiatives as a board.
 */
export function ProjectsView({ items, focus, projectsDir }: { items: Item[]; focus?: string; projectsDir: string | null }) {
  const place = projectsPlace(items, focus);
  if (place.view === 'initiative') return <InitiativeBoard key={place.item.id} item={place.item} items={items} />;
  if (place.view === 'project') return <ProjectBoard key={place.project?.id ?? LOOSE} project={place.project} target={place.target} items={items} />;
  return <ProjectList items={items} projectsDir={projectsDir} />;
}

/** Open projects, pinned first, then the most recently active; then finished ones. */
export function projectList(items: readonly Item[]): Item[] {
  const projects = items.filter((i) => i.kind === 'project');
  return [...initiativeOrder(items, projects.filter((p) => p.status === 'open')), ...projects.filter((p) => p.status !== 'open')];
}

function ProjectList({ items, projectsDir }: { items: Item[]; projectsDir: string | null }) {
  const [naming, setNaming] = useState(false);
  const projects = projectList(items);
  const loose = childrenOf(items, null).filter((i) => i.kind === 'initiative');
  return (
    <section className="page projects-page">
      <div className="board-head plain">
        <Breadcrumbs items={items} />
        <span className="row-actions">
          <button type="button" className="btn small" title="New project" onClick={() => setNaming(true)}>
            + New project
          </button>
        </span>
      </div>
      <p className="muted small board-note">
        Each project is a folder{projectsDir ? <> in <code>{projectsDir}</code></> : null}, its initiatives are folders inside it, and their entries folders inside those. Whatever you or an agent saves there shows up here.
      </p>
      <div className="project-panels" role="list" aria-label="Projects">
        {projects.map((p) => (
          <ProjectPanel key={p.id} project={p} items={items} onClick={() => go({ kind: 'tab', tab: 'projects', focus: p.id })} />
        ))}
        {loose.length > 0 && (
          <button type="button" role="listitem" className="project-panel plain" onClick={() => go({ kind: 'tab', tab: 'projects', focus: LOOSE })}>
            <span className="project-panel-title">No project</span>
            <span className="project-panel-sub muted small">
              {loose.length} initiative{loose.length === 1 ? '' : 's'} from Jira or elsewhere
            </span>
          </button>
        )}
        <button type="button" role="listitem" className="project-panel new" aria-label="New project" title="New project" onClick={() => setNaming(true)}>
          <span aria-hidden="true">+</span>
        </button>
      </div>
      {projects.length === 0 && loose.length === 0 && <p className="muted">No projects yet. Press + to make one: it becomes a folder, with its initiatives and entries as folders inside it. A folder you make there yourself becomes a project too.</p>}
      {naming && (
        <NewProjectDialog
          close={() => setNaming(false)}
          made={(p) => {
            setNaming(false);
            go({ kind: 'tab', tab: 'projects', focus: p.id });
          }}
        />
      )}
    </section>
  );
}

/**
 * One project full screen (or the initiatives outside any): its header, and its initiatives as a board,
 * each a full-height column, pinned first, then the most recently active, scrolling sideways. Escape or
 * the Projects crumb goes back to the list.
 */
function ProjectBoard({ project, target, items }: { project: Item | null; target: string | null; items: Item[] }) {
  const now = new Date(useNow(60_000));
  const [error, setError] = useState<string | null>(null);
  // Sub-initiatives start open; this holds the ones you folded (or, done ones, opened).
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<string | null>(null);
  // Arriving at an item in it (from a task's chip): everything above it unfolded, and it in view.
  useEffect(() => {
    if (!target) return;
    setToggled((cur) => {
      const next = new Set(cur);
      for (const x of [...pathOf(items, target), items.find((i) => i.id === target)]) if (x && x.status === 'open') next.delete(x.id);
      return next;
    });
    setTimeout(() => document.getElementById(`item-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' }), 50);
    // Only when the target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const toggle = (id: string) =>
    setToggled((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const top = childrenOf(items, project?.id ?? null).filter((i) => i.kind === 'initiative');
  const openTop = initiativeOrder(items, top.filter((i) => i.status === 'open'));
  const closedTop = top.filter((i) => i.status !== 'open');
  const ctx: Ctx = { items, now, toggled, toggle, editing, setEditing, onError: setError };
  const act = (p: Promise<unknown>) => p.then(() => setError(null), (e: Error) => setError(e.message));

  return (
    <section className="page init-page board-page">
      {project ? (
        <div {...look(project.id, 'board-head')}>
          <Breadcrumbs items={items} at={project} />
          <span className="row-actions">
            <button
              type="button"
              className={`btn small icon-btn pin-btn${project.pinnedFirst ? ' on' : ''}`}
              aria-pressed={project.pinnedFirst}
              aria-label={project.pinnedFirst ? `Unpin ${project.title}` : `Pin ${project.title}`}
              title={project.pinnedFirst ? 'Pinned: first in Projects. Press to unpin.' : 'Pin it first in Projects'}
              onClick={() => act(api.updateItem(project.id, { pinnedFirst: !project.pinnedFirst }))}
            >
              📌
            </button>
            <RevealButton item={project} onError={setError} />
            <EditButton item={project} editing={editing === project.id} onClick={() => setEditing(editing === project.id ? null : project.id)} />
          </span>
        </div>
      ) : (
        <>
          <div className="board-head plain">
            <Breadcrumbs items={items} at={null} />
          </div>
          <p className="small muted board-note">Initiatives outside any project (from Jira, say). Move one into a project from its ✎.</p>
        </>
      )}
      {project && (
        <div className="board-meta">
          <InitMeta item={project} ctx={ctx} />
          <FlagNote item={project} />
          <span className="board-add-init">
            <AddItem kind="initiative" parentId={project.id} placeholder="Add an initiative" onError={setError} compact />
          </span>
        </div>
      )}
      {project && editing === project.id && <ItemDetail key={project.id} item={project} items={items} onError={setError} />}
      {project?.notes && editing !== project.id && <p className="item-details board-notes">{project.notes}</p>}
      {error && <p className="error">{error}</p>}
      <div className="init-board">
        {openTop.length === 0 && (
          <p className="muted">{project ? 'No initiatives yet. Add one above: each becomes a column here, and a folder in the project’s.' : 'No open initiatives.'}</p>
        )}
        {openTop.map((i) => (
          <InitiativeColumn key={i.id} item={i} ctx={ctx} />
        ))}
        {closedTop.length > 0 && (
          <section className="init-col done-col">
            <div className="init-col-head">
              <h2 className="init-col-title muted">
                Done and dropped <span className="count">{closedTop.length}</span>
              </h2>
            </div>
            <div className="init-col-body">
              <ul className="initiatives">
                {closedTop.map((i) => (
                  <InitiativeNode key={i.id} item={i} ctx={ctx} depth={1} />
                ))}
              </ul>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}

/**
 * Where you are: Projects, then the project (or No project), then each initiative down to this one;
 * `at` left out is the list itself. Every crumb but the last opens that level; Escape goes up one.
 */
export function Breadcrumbs({ items, at }: { items: readonly Item[]; at?: Item | null }) {
  const trail = at ? [...pathOf(items, at.id), at] : [];
  const project = trail[0]?.kind === 'project' ? trail[0] : null;
  const inits = trail.filter((i) => i.kind === 'initiative');
  const crumbs: { key: string; label: string; focus: string | undefined; hue?: number }[] = [
    { key: 'list', label: 'Projects', focus: undefined },
    ...(at === undefined
      ? []
      : [project ? { key: project.id, label: project.title, focus: project.id, hue: lookOf(project.id).hue } : { key: LOOSE, label: 'No project', focus: LOOSE }]),
    ...inits.map((i) => ({ key: i.id, label: i.title, focus: `board:${i.id}`, hue: lookOf(i.id).hue })),
  ];
  const up = crumbs[crumbs.length - 2];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === 'Escape' && up && !t.closest('input, textarea, select, [contenteditable], .overlay')) go({ kind: 'tab', tab: 'projects', focus: up.focus });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [up?.focus]);
  return (
    <nav className="crumbs in-head" aria-label="Where you are">
      <ol>
        {crumbs.map((c, n) => {
          const last = n === crumbs.length - 1;
          const style = (c.hue !== undefined ? { '--look-hue': c.hue, zIndex: crumbs.length - n } : { zIndex: crumbs.length - n }) as CSSProperties;
          const cls = `crumb${c.hue !== undefined ? ' tinted' : ''}${n === 0 ? ' first' : ''}`;
          return (
            <li key={c.key} style={style}>
              {last ? (
                <span className={`${cls} current`} aria-current="page" title={c.label}>
                  <span className="crumb-label">{c.label}</span>
                </span>
              ) : (
                <button type="button" className={cls} title={c === up ? `${c.label} (Esc)` : c.label} onClick={() => go({ kind: 'tab', tab: 'projects', focus: c.focus })}>
                  <span className="crumb-label">{c.label}</span>
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** A project as a panel: its colour, title, and how many initiatives and entries it holds. */
function ProjectPanel({ project, items, onClick }: { project: Item; items: readonly Item[]; onClick: () => void }) {
  const inits = childrenOf(items, project.id).filter((i) => i.kind === 'initiative' && i.status === 'open').length;
  const { hue, pattern } = lookOf(project.id);
  return (
    <button
      type="button"
      role="listitem"
      className={`project-panel${project.status !== 'open' ? ' is-done' : ''}`}
      style={{ '--look-hue': hue } as CSSProperties}
      title={project.title}
      onClick={onClick}
    >
      <span className={`project-panel-band look look-${pattern}`} aria-hidden="true" />
      <span className="project-panel-title">
        {project.pinnedFirst && <span aria-hidden="true">📌 </span>}
        {project.title}
      </span>
      <span className="project-panel-sub muted small">
        {inits} initiative{inits === 1 ? '' : 's'}
        {project.status !== 'open' ? ` · ${project.status}` : ''}
      </span>
      <StageCounts items={items} id={project.id} />
    </button>
  );
}

/** Names a new project, then makes it (and its folder). */
function NewProjectDialog({ close, made }: { close: () => void; made: (p: Item) => void }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      made(await api.addItem({ kind: 'project', title, parentId: null }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="overlay" onClick={close}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
        onSubmit={submit}
      >
        <h2 id="new-project-title">New project</h2>
        <label className="field">
          <span>Name</span>
          <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Snap" />
        </label>
        <p className="muted small">It becomes a folder in the projects folder, with its initiatives and entries as folders inside it.</p>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim() || busy}>
            {busy ? 'Making…' : 'Make it'}
          </button>
        </div>
      </form>
    </div>
  );
}

interface Ctx {
  items: Item[];
  now: Date;
  toggled: Set<string>;
  toggle: (id: string) => void;
  editing: string | null;
  setEditing: (id: string | null) => void;
  onError: (m: string | null) => void;
}

/** How many open entries under an item are at each stage. */
export function StageCounts({ items, id }: { items: readonly Item[]; id: string }) {
  const entries = descendantsOf(items, id).filter((i) => i.kind === 'entry' && i.status === 'open');
  if (entries.length === 0) return null;
  return (
    <span className="stage-counts" title="Open entries by stage">
      {LIFECYCLES.map(({ stage, title }) => {
        const n = entries.filter((e) => lifecycleOf(e) === stage).length;
        return n > 0 ? (
          <span key={stage} className={`stage-chip stage-${stage}`}>
            {n} {title.toLowerCase()}
          </span>
        ) : null;
      })}
    </span>
  );
}

/** An item's entries by stage, its target, importance and links. */
function InitMeta({ item, ctx }: { item: Item; ctx: Ctx }) {
  return (
    <span className="init-meta">
      <StageCounts items={ctx.items} id={item.id} />
      {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, ctx.now)}</span>}
      {item.importance !== null && <span className={`pill importance-${item.importance}`}>{IMPORTANCE[item.importance]} importance</span>}
      {item.status === 'dropped' && <span className="pill">dropped</span>}
      {item.closedBy === 'jira' && <span className="pill">closed by Jira</span>}
      <LinkChips links={item.links} />
    </span>
  );
}

/** A top-level initiative: its head stays put, its contents scroll. */
function InitiativeColumn({ item, ctx }: { item: Item; ctx: Ctx }) {
  const { items, editing, setEditing, onError } = ctx;
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));
  return (
    <section id={`item-${item.id}`} className={`init-col${item.pinnedFirst ? ' pinned' : ''}`}>
      <div {...look(item.id, 'init-col-head')} onDoubleClick={openBoardOn(item)} title="Double-click to open full screen">
        <div className="init-col-titlebar">
          <h2 className="init-col-title" title={item.title}>
            {item.title}
          </h2>
          <span className="row-actions">
            <button
              type="button"
              className={`btn small icon-btn pin-btn${item.pinnedFirst ? ' on' : ''}`}
              aria-pressed={item.pinnedFirst}
              aria-label={item.pinnedFirst ? `Unpin ${item.title}` : `Pin ${item.title}`}
              title={item.pinnedFirst ? 'Pinned: first on this board, and +10 on the day plan. Press to unpin.' : 'Pin it first, and score its work higher on the day plan'}
              onClick={() => act(api.updateItem(item.id, { pinnedFirst: !item.pinnedFirst }))}
            >
              📌
            </button>
            <BoardButton item={item} />
            <EditButton item={item} editing={editing === item.id} onClick={() => setEditing(editing === item.id ? null : item.id)} />
          </span>
        </div>
      </div>
      <div className="init-col-meta">
        <InitMeta item={item} ctx={ctx} />
        <FlagNote item={item} />
      </div>
      <div className="init-col-body">
        {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={onError} />}
        <InitContents item={item} ctx={ctx} depth={0} adding={false} />
      </div>
      <div className="init-col-foot">
        <AddChild parent={item} onError={onError} />
      </div>
    </section>
  );
}

/** What an initiative holds, stacked: notes, open entries, tasks, sub-initiatives, adding, then what's finished. */
function InitContents({ item, ctx, depth, adding = true }: { item: Item; ctx: Ctx; depth: number; adding?: boolean }) {
  const { items, now, editing, setEditing, onError } = ctx;
  const kids = childrenOf(items, item.id);
  const openEntries = kids.filter((k) => k.kind === 'entry' && k.status === 'open');
  const openSubs = kids.filter((k) => k.kind === 'initiative' && k.status === 'open');
  const openTasks = kids.filter((k) => k.kind === 'task' && k.status === 'open');
  const closedKids = kids.filter((k) => k.status !== 'open');
  return (
    <>
      {item.notes && editing !== item.id && <p className="item-details">{item.notes}</p>}
      {openEntries.length > 0 && (
        <ul className="entries">
          {openEntries.map((e, i) => (
            <EntryCard key={e.id} item={e} ctx={ctx} move={{ up: i > 0, down: i < openEntries.length - 1 }} />
          ))}
        </ul>
      )}
      {openTasks.length > 0 && (
        <ul className="tasks">
          {openTasks.map((t, i) => (
            <TaskRow
              key={t.id}
              task={t}
              items={items}
              now={now}
              open={editing === t.id}
              toggle={() => setEditing(editing === t.id ? null : t.id)}
              onError={onError}
              showParent={false}
              move={{ up: i > 0, down: i < openTasks.length - 1 }}
            />
          ))}
        </ul>
      )}
      {openEntries.length === 0 && openTasks.length === 0 && openSubs.length === 0 && item.status === 'open' && <p className="muted small">Nothing here yet.</p>}
      {openSubs.length > 0 && (
        <ul className="initiatives">
          {openSubs.map((s, i) => (
            <InitiativeNode key={s.id} item={s} ctx={ctx} depth={depth + 1} move={{ up: i > 0, down: i < openSubs.length - 1 }} />
          ))}
        </ul>
      )}
      {adding && item.status === 'open' && (
        <div className="add-stack">
          <AddChild parent={item} onError={onError} />
        </div>
      )}
      {closedKids.length > 0 && (
        <details className="done-list nested">
          <summary>
            Done and dropped <span className="count">{closedKids.length}</span>
          </summary>
          <ul className="tasks">
            {closedKids.map((k) =>
              k.kind === 'task' ? (
                <TaskRow key={k.id} task={k} items={items} now={now} open={editing === k.id} toggle={() => setEditing(editing === k.id ? null : k.id)} onError={onError} showParent={false} />
              ) : k.kind === 'entry' ? (
                <EntryCard key={k.id} item={k} ctx={ctx} />
              ) : (
                <InitiativeNode key={k.id} item={k} ctx={ctx} depth={depth + 1} />
              ),
            )}
          </ul>
        </details>
      )}
    </>
  );
}

type EntryCtx = Pick<Ctx, 'items' | 'now' | 'editing' | 'setEditing' | 'onError'>;

/** An entry: its stage, title and what it has; its title or ✎ opens its details, files and tasks. */
export function EntryCard({ item, ctx, move, extra, liProps }: { item: Item; ctx: EntryCtx; move?: { up: boolean; down: boolean }; extra?: ReactNode; liProps?: HTMLAttributes<HTMLLIElement> }) {
  const { items, now, editing, setEditing, onError } = ctx;
  const open = editing === item.id;
  const stage = lifecycleOf(item);
  const stageTitle = LIFECYCLES.find((l) => l.stage === stage)!.title;
  const tasks = childrenOf(items, item.id).filter((t) => t.kind === 'task' && t.status !== 'dropped');
  const openTasks = tasks.filter((t) => t.status === 'open');
  const done = tasks.length - openTasks.length;
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));
  return (
    <li {...liProps} id={`item-${item.id}`} className={`card entry stage-${stage}${item.status !== 'open' ? ' is-done' : ''}${open ? ' is-open' : ''}`}>
      <div className="entry-head">
        <span className={`stage-chip stage-${stage}`} title={item.lifecycle ? `${stageTitle}: set by you` : `${stageTitle}: worked out from what it has`}>
          {stageTitle}
          {item.lifecycle ? ' •' : ''}
        </span>
        <button type="button" className="entry-title" aria-expanded={open} onClick={() => setEditing(open ? null : item.id)}>
          {item.title}
        </button>
        <span className="row-actions">
          {move && (
            <>
              <button type="button" className="btn small" disabled={!move.up} aria-label={`Move ${item.title} up`} onClick={() => act(api.moveItem(item.id, -1))}>
                ↑
              </button>
              <button type="button" className="btn small" disabled={!move.down} aria-label={`Move ${item.title} down`} onClick={() => act(api.moveItem(item.id, 1))}>
                ↓
              </button>
            </>
          )}
          <EditButton item={item} editing={open} onClick={() => setEditing(open ? null : item.id)} />
        </span>
      </div>
      <div className="entry-meta">
        {extra}
        {item.files.length > 0 && (
          <span className="pill" title={item.files.slice(0, 20).join('\n')}>
            📄 {item.files.length} file{item.files.length === 1 ? '' : 's'}
          </span>
        )}
        {tasks.length > 0 && (
          <span className="pips" role="img" aria-label={`${done} of ${tasks.length} tasks done`}>
            {tasks.map((t) => (
              <span key={t.id} className={`pip${t.status === 'done' ? ' done' : ''}`} title={`${t.title}${t.status === 'done' ? ' (done)' : ''}`} />
            ))}
          </span>
        )}
        {item.due && item.status === 'open' && <span className="pill">target {dueLabel(item.due, now)}</span>}
        <LinkChips links={item.links} />
      </div>
      <FlagNote item={item} />
      {open && (
        <div className="entry-body">
          <ItemDetail key={item.id} item={item} items={items} onError={onError} />
          {openTasks.length > 0 && (
            <ul className="tasks">
              {openTasks.map((t) => (
                <TaskRow key={t.id} task={t} items={items} now={now} open={false} toggle={() => go({ kind: 'tab', tab: 'tasks', focus: t.id })} onError={onError} showParent={false} />
              ))}
            </ul>
          )}
          {item.status === 'open' && <AddItem kind="task" parentId={item.id} placeholder="Add a task to it" onError={onError} compact />}
        </div>
      )}
    </li>
  );
}

/** A sub-initiative (or a finished one): a card in its column, open unless it's finished or you folded it. */
function InitiativeNode({ item, ctx, depth, move }: { item: Item; ctx: Ctx; depth: number; move?: { up: boolean; down: boolean } }) {
  const { items, toggled, toggle, editing, setEditing, onError } = ctx;
  const startsOpen = item.status === 'open';
  const isOpen = startsOpen !== toggled.has(item.id);
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));

  return (
    <li id={`item-${item.id}`} className={`card initiative depth-${Math.min(depth, 3)}${item.status !== 'open' ? ' is-done' : ''}`}>
      <div {...look(item.id, 'init-head')} onDoubleClick={openBoardOn(item)}>
        <button type="button" className="disclosure" aria-expanded={isOpen} aria-label={isOpen ? `Fold ${item.title}` : `Open ${item.title}`} onClick={() => toggle(item.id)}>
          {isOpen ? '▾' : '▸'}
        </button>
        <button type="button" className="init-title" onClick={() => toggle(item.id)}>
          {item.title}
        </button>
        <span className="row-actions">
          {move && (
            <>
              <button type="button" className="btn small" disabled={!move.up} aria-label={`Move ${item.title} up`} onClick={() => act(api.moveItem(item.id, -1))}>
                ↑
              </button>
              <button type="button" className="btn small" disabled={!move.down} aria-label={`Move ${item.title} down`} onClick={() => act(api.moveItem(item.id, 1))}>
                ↓
              </button>
            </>
          )}
          <BoardButton item={item} />
          <EditButton item={item} editing={editing === item.id} onClick={() => setEditing(editing === item.id ? null : item.id)} />
        </span>
      </div>
      <InitMeta item={item} ctx={ctx} />
      <FlagNote item={item} />
      {editing === item.id && <ItemDetail key={item.id} item={item} items={items} onError={onError} />}
      {isOpen && (
        <div className="init-body">
          <InitContents item={item} ctx={ctx} depth={depth} />
        </div>
      )}
    </li>
  );
}

/** Double-clicking a header opens it full screen, unless it's on one of the header's buttons. */
function openBoardOn(item: Item) {
  return (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('.row-actions, input, select, textarea')) return;
    window.getSelection()?.removeAllRanges();
    go({ kind: 'tab', tab: 'projects', focus: `board:${item.id}` });
  };
}

/** ⤢ opens the initiative full screen, its entries by stage. */
function BoardButton({ item }: { item: Item }) {
  return (
    <button type="button" className="btn small icon-btn" aria-label={`Open ${item.title} full screen`} title="Open full screen: entries by stage" onClick={() => go({ kind: 'tab', tab: 'projects', focus: `board:${item.id}` })}>
      ⤢
    </button>
  );
}

/** 📂 opens the item's folder in Finder. */
export function RevealButton({ item, onError }: { item: Item; onError: (m: string | null) => void }) {
  return (
    <button
      type="button"
      className="btn small icon-btn"
      aria-label={`Open ${item.title}’s folder`}
      title={`Open its folder in Finder: ${item.path ?? ''}`}
      onClick={() => api.revealItem(item.id).then(() => onError(null), (e: Error) => onError(e.message))}
    >
      📂
    </button>
  );
}

/** ✎ opens an item's details; pressed, it closes them. */
export function EditButton({ item, editing, onClick }: { item: Item; editing: boolean; onClick: () => void }) {
  const label = editing ? `Close ${item.title}` : `Edit ${item.title}`;
  return (
    <button type="button" className={`btn small icon-btn${editing ? ' on' : ''}`} aria-pressed={editing} aria-label={label} title={editing ? 'Close' : 'Edit'} onClick={onClick}>
      ✎
    </button>
  );
}

const ADD_KINDS: { kind: ItemKind; label: string; placeholder: string }[] = [
  { kind: 'entry', label: 'Entry', placeholder: 'Add an entry' },
  { kind: 'task', label: 'Task', placeholder: 'Add a task' },
  { kind: 'initiative', label: 'Sub-initiative', placeholder: 'Add a sub-initiative' },
];

/** One box for adding to an initiative: an entry (the default), a task or a sub-initiative. */
export function AddChild({ parent, onError, only }: { parent: Item; onError: (m: string | null) => void; only?: readonly ItemKind[] }) {
  const kinds = ADD_KINDS.filter((k) => canHold(parent.kind, k.kind) && (!only || only.includes(k.kind)));
  const [kind, setKind] = useState<ItemKind>(kinds[0]?.kind ?? 'task');
  const chosen = kinds.find((k) => k.kind === kind) ?? kinds[0];
  if (!chosen) return null;
  return (
    <div className="add-child">
      {kinds.length > 1 && (
        <select aria-label="What to add" value={chosen.kind} onChange={(e) => setKind(e.target.value as ItemKind)}>
          {kinds.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
      )}
      <AddItem kind={chosen.kind} parentId={parent.id} placeholder={chosen.placeholder} onError={onError} compact />
    </div>
  );
}

function AddItem({
  kind,
  parentId,
  placeholder,
  onError,
  compact,
  onAdded,
}: {
  kind: ItemKind;
  parentId: string | null;
  placeholder: string;
  onError: (m: string | null) => void;
  compact?: boolean;
  onAdded?: (item: Item) => void;
}) {
  const [title, setTitle] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const item = await api.addItem({ kind, title, parentId });
      setTitle('');
      onError(null);
      onAdded?.(item);
    } catch (err) {
      onError((err as Error).message);
    }
  };
  return (
    <form className={compact ? 'add-row compact' : 'card add-form'} onSubmit={submit}>
      <div className="add-row">
        <input aria-label={placeholder} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={placeholder} />
        <button type="submit" className={`btn${compact ? ' small' : ' primary'}`} disabled={!title.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}
