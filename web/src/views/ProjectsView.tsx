import { useState, type CSSProperties } from 'react';
import type { Repo, Session } from '../../../shared/agents.ts';
import { childrenOf, isWorkItem, type Item } from '../../../shared/items.ts';
import { lookOf } from '../../../shared/look.ts';
import { LOOSE, projectList, projectsPlace } from '../../../shared/projects.ts';
import { Breadcrumbs } from '../components/Breadcrumbs.tsx';
import { ItemIcon } from '../components/ItemIcon.tsx';
import { NewItemDialog, RenameDialog } from '../components/ItemDialogs.tsx';
import { ProjectExplorer } from '../components/ProjectExplorer.tsx';
import { StageCounts } from '../components/StageCounts.tsx';
import { go } from '../route.ts';



/**
 * Projects: a panel each (each one a folder in the projects folder), and a dashed + panel that makes a
 * new one. Pressing a panel opens the project: its explorer, inspector and agent.
 */
export function ProjectsView({ items, sessions, focus, projectsDir, repos }: { items: Item[]; sessions: readonly Session[]; focus?: string; projectsDir: string | null; repos: readonly Repo[] }) {
  const place = projectsPlace(items, focus);
  if (place.view === 'project') return <ProjectPage key={place.project?.id ?? LOOSE} project={place.project} target={place.target} items={items} sessions={sessions} repos={repos} />;
  return <ProjectList items={items} projectsDir={projectsDir} />;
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
function ProjectPage({ project, target, items, sessions, repos }: { project: Item | null; target: string | null; items: Item[]; sessions: readonly Session[]; repos: readonly Repo[] }) {
  // A task selects the folder item it's under, unless it's a work item (a ticket of a thread), which opens itself.
  let selected = target ? (items.find((i) => i.id === target) ?? null) : null;
  if (selected?.kind === 'task' && !isWorkItem(items, selected)) selected = items.find((i) => i.id === selected!.parentId) ?? null;
  const at = selected ?? project;
  const [renaming, setRenaming] = useState<Item | null>(null);
  return (
    <section className="page project-page">
      <Breadcrumbs
        items={items}
        at={at}
        actions={
          at ? (
            <button type="button" className="btn small icon-btn" title="Rename" aria-label={`Rename ${at.title}`} onClick={() => setRenaming(at)}>
              ✎
            </button>
          ) : undefined
        }
      />
      {renaming && <RenameDialog item={renaming} close={() => setRenaming(null)} />}
      <ProjectExplorer project={project} selected={selected && selected.id !== project?.id ? selected : null} items={items} sessions={sessions} repos={repos} />
    </section>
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
        <ItemIcon item={project} size={22} />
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

