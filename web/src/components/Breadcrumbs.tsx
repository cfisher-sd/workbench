import { useCallback, useEffect, useState, type CSSProperties, type MouseEvent } from 'react';
import type { Repo, Session } from '../../../shared/agents.ts';
import { pathOf, type Item } from '../../../shared/items.ts';
import { LOOSE } from '../../../shared/projects.ts';
import { go } from '../route.ts';
import { RenameDialog } from './ItemDialogs.tsx';
import { ItemIcon } from './ItemIcon.tsx';
import { RowMenu } from './RowMenu.tsx';
import { QueueButton } from './WorkQueue.tsx';

/**
 * Where you are: Projects, then the project (or No project), then each initiative (and thread) down to this one;
 * `at` left out is the list itself. Every crumb but the last opens that level; Escape goes up one.
 * Right-click a project, initiative or thread crumb to rename it. Inside a project, a Work queue button
 * sits apart at the right end and opens the project's queue view (`queueOpen`: it's open, so Escape
 * goes back to the project).
 */
export function Breadcrumbs({ items, at, sessions = [], repos = [], queueOpen = false }: { items: readonly Item[]; at?: Item | null; sessions?: readonly Session[]; repos?: readonly Repo[]; queueOpen?: boolean }) {
  const [menu, setMenu] = useState<{ item: Item; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<Item | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const onMenu = (item: Item | undefined) => (e: MouseEvent<HTMLElement>) => {
    if (!item || item.kind === 'task') return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ item, x: e.clientX || r.left + 16, y: e.clientY || r.bottom });
  };
  const trail = at ? [...pathOf(items, at.id), at] : [];
  const project = trail[0]?.kind === 'project' ? trail[0] : null;
  // A work item (a task) shows as its ticket's key, after its thread.
  const below = trail.filter((i) => i.kind === 'initiative' || i.kind === 'thread' || (i.kind === 'task' && i === at));
  const crumbs: { key: string; label: string; focus: string | undefined; item?: Item }[] = [
    { key: 'list', label: 'Projects', focus: undefined },
    ...(at === undefined
      ? []
      : [project ? { key: project.id, label: project.title, focus: project.id, item: project } : { key: LOOSE, label: 'No project', focus: LOOSE }]),
    ...below.map((i) => ({ key: i.id, label: i.kind === 'task' ? ticketKey(i) : i.title, focus: i.id, item: i })),
  ];
  const up = queueOpen ? crumbs[crumbs.length - 1] : crumbs[crumbs.length - 2];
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
          const style: CSSProperties = { zIndex: crumbs.length - n };
          const cls = `crumb${n === 0 ? ' first' : ''}`;
          return (
            <li key={c.key} style={style}>
              {last ? (
                <span className={`${cls} current last`} aria-current="page" tabIndex={c.item && c.item.kind !== 'task' ? 0 : undefined} onContextMenu={onMenu(c.item)}>
                  {c.item && <ItemIcon item={c.item} size={18} />}
                  <span className="crumb-label" title={c.label}>
                    {c.label}
                  </span>
                </span>
              ) : (
                <button type="button" className={cls} title={c === up ? `${c.label} (Esc)` : c.label} onClick={() => go({ kind: 'tab', tab: 'projects', focus: c.focus })} onContextMenu={onMenu(c.item)}>
                  {c.item && <ItemIcon item={c.item} size={14} />}
                  <span className="crumb-label">{c.label}</span>
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {project && <QueueButton project={project} items={items} sessions={sessions} repos={repos} open={queueOpen} />}
      {menu && <RowMenu x={menu.x} y={menu.y} label={`${menu.item.title}: actions`} entries={[{ label: 'Rename…', run: () => setRenaming(menu.item) }]} close={closeMenu} />}
      {renaming && <RenameDialog item={renaming} close={() => setRenaming(null)} />}
    </nav>
  );
}

function ticketKey(i: Item): string {
  const l = i.links.find((x) => x.type === 'jira');
  return l?.type === 'jira' ? l.key : i.title;
}
