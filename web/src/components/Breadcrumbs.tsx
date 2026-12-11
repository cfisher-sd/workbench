import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { pathOf, type Item } from '../../../shared/items.ts';
import { lookOf } from '../../../shared/look.ts';
import { LOOSE } from '../../../shared/projects.ts';
import { go } from '../route.ts';
import { ItemIcon } from './ItemIcon.tsx';

/**
 * Where you are: Projects, then the project (or No project), then each initiative (and thread) down to this one;
 * `at` left out is the list itself. Every crumb but the last opens that level; Escape goes up one.
 */
export function Breadcrumbs({ items, at, actions }: { items: readonly Item[]; at?: Item | null; actions?: ReactNode }) {
  const trail = at ? [...pathOf(items, at.id), at] : [];
  const project = trail[0]?.kind === 'project' ? trail[0] : null;
  // A work item (a task) shows as its ticket's key, after its thread.
  const below = trail.filter((i) => i.kind === 'initiative' || i.kind === 'thread' || (i.kind === 'task' && i === at));
  const crumbs: { key: string; label: string; focus: string | undefined; hue?: number; item?: Item }[] = [
    { key: 'list', label: 'Projects', focus: undefined },
    ...(at === undefined
      ? []
      : [project ? { key: project.id, label: project.title, focus: project.id, hue: lookOf(project.id).hue, item: project } : { key: LOOSE, label: 'No project', focus: LOOSE }]),
    ...below.map((i) => ({ key: i.id, label: i.kind === 'task' ? ticketKey(i) : i.title, focus: i.id, item: i })),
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

function ticketKey(i: Item): string {
  const l = i.links.find((x) => x.type === 'jira');
  return l?.type === 'jira' ? l.key : i.title;
}
