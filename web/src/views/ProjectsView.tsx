import { useEffect, useState, type CSSProperties, type FormEvent, type HTMLAttributes, type ReactNode } from 'react';
import type { Session } from '../../../shared/agents.ts';
import { lookOf } from '../../../shared/look.ts';
import { canHold, childrenOf, descendantsOf, dueLabel, initiativeOrder, lifecycleOf, LIFECYCLES, pathOf, type Item, type ItemKind } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { FlagNote } from '../components/FlagNote.tsx';
import { InitiativeBoard } from '../components/InitiativeBoard.tsx';
import { ProjectExplorer } from '../components/ProjectExplorer.tsx';
import { ItemIcon } from '../components/ItemIcon.tsx';
import { go } from '../route.ts';
import { ItemDetail } from '../components/ItemDetail.tsx';
import { LinkChips } from '../components/LinkChips.tsx';
import { TaskRow } from '../components/TaskRow.tsx';

/** An item's own header colour and pattern (see shared/look.ts). */
export function look(id: string, className: string): { className: string; style: CSSProperties } {
  const { hue, pattern } = lookOf(id);
  return { className: `${className} look look-${pattern}`, style: { '--look-hue': hue } as CSSProperties };
}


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
export function ProjectsView({ items, sessions, focus, projectsDir }: { items: Item[]; sessions: readonly Session[]; focus?: string; projectsDir: string | null }) {
  const place = projectsPlace(items, focus);
  if (place.view === 'initiative') return <InitiativeBoard key={place.item.id} item={place.item} items={items} />;
  if (place.view === 'project') return <ProjectBoard key={place.project?.id ?? LOOSE} project={place.project} target={place.target} items={items} sessions={sessions} />;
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
      <Breadcrumbs items={items} />
      <p className="muted small board-note">
        Each project is a folder{projectsDir ? <> in <code>{projectsDir}</code></> : null}, its initiatives are folders inside it, and their threads folders inside those. Whatever you or an agent saves there shows up here.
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
      {projects.length === 0 && loose.length === 0 && <p className="muted">No projects yet. Press + to make one: it becomes a folder, with its initiatives and threads as folders inside it. A folder you make there yourself becomes a project too.</p>}
      {naming && (
        <NewItemDialog
          parent={null}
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
 * One project (or the initiatives outside any): a header in its colour, its breadcrumbs following what
 * you've selected, then the explorer and the inspector side by side.
 */
function ProjectBoard({ project, target, items, sessions }: { project: Item | null; target: string | null; items: Item[]; sessions: readonly Session[] }) {
  const [error, setError] = useState<string | null>(null);
  // A task selects the folder item it's under.
  let selected = target ? (items.find((i) => i.id === target) ?? null) : null;
  if (selected?.kind === 'task') selected = items.find((i) => i.id === selected!.parentId) ?? null;
  const at = selected ?? project;
  const [renaming, setRenaming] = useState<Item | null>(null);
  return (
    <section className="page init-page board-page">
      <Breadcrumbs
        items={items}
        at={at}
        actions={
          at ? (
            <>
              {at.kind === 'initiative' && (
                <button type="button" className="btn small icon-btn" title="Its threads by stage, full screen" aria-label={`Open ${at.title}’s threads by stage`} onClick={() => go({ kind: 'tab', tab: 'projects', focus: `board:${at.id}` })}>
                  ⤢
                </button>
              )}
              <button type="button" className="btn small icon-btn" title="Rename" aria-label={`Rename ${at.title}`} onClick={() => setRenaming(at)}>
                ✎
              </button>
              <RevealButton item={at} onError={setError} />
            </>
          ) : undefined
        }
      />
      {renaming && <RenameDialog item={renaming} close={() => setRenaming(null)} />}
      {error && <p className="error">{error}</p>}
      <ProjectExplorer project={project} selected={selected && selected.id !== project?.id ? selected : null} items={items} sessions={sessions} />
    </section>
  );
}

/**
 * Where you are: Projects, then the project (or No project), then each initiative (and thread) down to this one;
 * `at` left out is the list itself. Every crumb but the last opens that level; Escape goes up one.
 */
export function Breadcrumbs({ items, at, actions }: { items: readonly Item[]; at?: Item | null; actions?: ReactNode }) {
  const trail = at ? [...pathOf(items, at.id), at] : [];
  const project = trail[0]?.kind === 'project' ? trail[0] : null;
  const below = trail.filter((i) => i.kind === 'initiative' || i.kind === 'thread');
  const crumbs: { key: string; label: string; focus: string | undefined; hue?: number; item?: Item }[] = [
    { key: 'list', label: 'Projects', focus: undefined },
    ...(at === undefined
      ? []
      : [project ? { key: project.id, label: project.title, focus: project.id, hue: lookOf(project.id).hue, item: project } : { key: LOOSE, label: 'No project', focus: LOOSE }]),
    ...below.map((i) => ({ key: i.id, label: i.title, focus: i.id, hue: i.kind === 'initiative' ? lookOf(i.id).hue : undefined, item: i })),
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
    <nav className="crumbs crumb-bar" aria-label="Where you are">
      <ol>
        {crumbs.map((c, n) => {
          const last = n === crumbs.length - 1;
          const style = (c.hue !== undefined ? { '--look-hue': c.hue, zIndex: crumbs.length - n } : { zIndex: crumbs.length - n }) as CSSProperties;
          const cls = `crumb${c.hue !== undefined ? ' tinted' : ''}${n === 0 ? ' first' : ''}`;
          return (
            <li key={c.key} style={style}>
              {last ? (
                <span className={`${cls} current last`} aria-current="page">
                  {c.hue !== undefined && c.item && <span className={`crumb-pattern look look-${lookOf(c.item.id).pattern}`} aria-hidden="true" />}
                  {c.item && <ItemIcon item={c.item} size={18} />}
                  <span className="crumb-label" title={c.label}>
                    {c.label}
                  </span>
                  {actions && <span className="crumb-actions">{actions}</span>}
                </span>
              ) : (
                <button type="button" className={cls} title={c === up ? `${c.label} (Esc)` : c.label} onClick={() => go({ kind: 'tab', tab: 'projects', focus: c.focus })}>
                  {c.item && <ItemIcon item={c.item} size={14} />}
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

/** A project as a panel: its colour, title, and how many initiatives and threads it holds. */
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
        <ItemIcon item={project} size={17} />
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

const NEW_KINDS: { kind: ItemKind; label: string; hint: string; example: string }[] = [
  { kind: 'project', label: 'Project', hint: 'A folder in the projects folder, with its initiatives and threads as folders inside it.', example: 'e.g. Snap' },
  { kind: 'initiative', label: 'Initiative', hint: 'A folder inside it, for a body of work: its threads go inside.', example: 'e.g. Draft swap' },
  { kind: 'thread', label: 'Thread', hint: 'A folder for one piece of work, from idea (concept) through exploration to execution.', example: 'e.g. Pick the swap UI' },
  { kind: 'task', label: 'Task', hint: 'A quick to-do, kept in Workbench (not a folder).', example: 'e.g. Ask design for mocks' },
];

/** Names a new project (`parent` null) or a new item under `parent`, picking its kind when there's a choice, then makes it. */
export function NewItemDialog({ parent, close, made }: { parent: Item | null; close: () => void; made: (item: Item) => void }) {
  // Tasks are added in an item's inspector (its tasks.md), not made here.
  const kinds = NEW_KINDS.filter((k) => k.kind !== 'task' && (parent ? canHold(parent.kind, k.kind) : k.kind === 'project'));
  const [kind, setKind] = useState<ItemKind>(kinds[0]!.kind);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = kinds.find((k) => k.kind === kind) ?? kinds[0]!;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      made(await api.addItem({ kind: chosen.kind, title, parentId: parent?.id ?? null }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const label = (k: ItemKind) => (k === 'initiative' && parent?.kind === 'initiative' ? 'Sub-initiative' : NEW_KINDS.find((x) => x.kind === k)!.label);
  return (
    <div className="overlay" onClick={close}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-item-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
        onSubmit={submit}
      >
        <h2 id="new-item-title">{parent ? <>Add to {parent.title}</> : 'New project'}</h2>
        {kinds.length > 1 && (
          <div className="kind-choice" role="radiogroup" aria-label="What to add">
            {kinds.map((k) => (
              <button key={k.kind} type="button" role="radio" aria-checked={k.kind === chosen.kind} className={`kind-option${k.kind === chosen.kind ? ' on' : ''}`} onClick={() => setKind(k.kind)}>
                {label(k.kind)}
              </button>
            ))}
          </div>
        )}
        <label className="field">
          <span>{kinds.length > 1 ? 'Name' : `${label(chosen.kind)} name`}</span>
          <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={chosen.example} />
        </label>
        <p className="muted small">{chosen.hint}</p>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim() || busy}>
            {busy ? 'Adding…' : `Add ${label(chosen.kind).toLowerCase()}`}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Renames an item; for a project, initiative or thread its folder is renamed to match. */
export function RenameDialog({ item, close }: { item: Item; close: () => void }) {
  const [title, setTitle] = useState(item.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = title.trim() !== '' && title.trim() !== item.title;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    try {
      await api.updateItem(item.id, { title: title.trim() });
      close();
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
        aria-labelledby="rename-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
        onSubmit={submit}
      >
        <h2 id="rename-title">Rename {item.kind}</h2>
        <label className="field">
          <span>Name</span>
          <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
        </label>
        {item.kind !== 'task' && <p className="muted small">Its folder is renamed to match.</p>}
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!changed || busy}>
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </div>
      </form>
    </div>
  );
}

interface Ctx {
  items: Item[];
  now: Date;
  editing: string | null;
  setEditing: (id: string | null) => void;
  onError: (m: string | null) => void;
}

/** How many open threads under an item are at each stage. */
export function StageCounts({ items, id }: { items: readonly Item[]; id: string }) {
  const threads = descendantsOf(items, id).filter((i) => i.kind === 'thread' && i.status === 'open');
  if (threads.length === 0) return null;
  return (
    <span className="stage-counts" title="Open threads by stage">
      {LIFECYCLES.map(({ stage, title }) => {
        const n = threads.filter((e) => lifecycleOf(e) === stage).length;
        return n > 0 ? (
          <span key={stage} className={`stage-chip stage-${stage}`}>
            {n} {title.toLowerCase()}
          </span>
        ) : null;
      })}
    </span>
  );
}

type ThreadCtx = Pick<Ctx, 'items' | 'now' | 'editing' | 'setEditing' | 'onError'>;

/** A thread: its stage, title and what it has; its title or ✎ opens its details, files and tasks. */
export function ThreadCard({ item, ctx, move, extra, liProps }: { item: Item; ctx: ThreadCtx; move?: { up: boolean; down: boolean }; extra?: ReactNode; liProps?: HTMLAttributes<HTMLLIElement> }) {
  const { items, now, editing, setEditing, onError } = ctx;
  const open = editing === item.id;
  const stage = lifecycleOf(item);
  const stageTitle = LIFECYCLES.find((l) => l.stage === stage)!.title;
  const tasks = childrenOf(items, item.id).filter((t) => t.kind === 'task' && t.status !== 'dropped');
  const openTasks = tasks.filter((t) => t.status === 'open');
  const done = tasks.length - openTasks.length;
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));
  return (
    <li {...liProps} id={`item-${item.id}`} className={`card thread stage-${stage}${item.status !== 'open' ? ' is-done' : ''}${open ? ' is-open' : ''}`}>
      <div className="thread-head">
        <span className={`stage-chip stage-${stage}`} title={item.lifecycle ? `${stageTitle}: set by you` : `${stageTitle}: worked out from what it has`}>
          {stageTitle}
          {item.lifecycle ? ' •' : ''}
        </span>
        <button type="button" className="thread-title" aria-expanded={open} onClick={() => setEditing(open ? null : item.id)}>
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
      <div className="thread-meta">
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
        <div className="thread-body">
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
  { kind: 'thread', label: 'Thread', placeholder: 'Add a thread' },
  { kind: 'task', label: 'Task', placeholder: 'Add a task' },
  { kind: 'initiative', label: 'Sub-initiative', placeholder: 'Add a sub-initiative' },
];

/** One box for adding to an initiative: a thread (the default), a task or a sub-initiative. */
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
