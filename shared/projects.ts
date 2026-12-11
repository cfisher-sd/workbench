// Where the Projects tab is, from its address: the list of projects, or one project (or the
// initiatives outside any) with something in it selected; and the order projects are listed in.

import { byFolder, childrenOf, initiativeOrder, pathOf, type Item } from './items.ts';

/** The project an item is in (itself, for a project), or null. */
function projectOf(items: readonly Item[], id: string): Item | null {
  const self = items.find((i) => i.id === id);
  if (self?.kind === 'project') return self;
  return pathOf(items, id).find((p) => p.kind === 'project') ?? null;
}

/** Where Projects is: the list, or one project (or the initiatives outside any) with an item in it selected. */
export type ProjectsPlace = { view: 'list' } | { view: 'project'; project: Item | null; target: string | null };

/**
 * What a Projects focus names: `loose`, a project, or any item in one (shown in its project, selected).
 * An old `board:<initiative>` link (the stage board is gone) selects that initiative.
 */
export function projectsPlace(items: readonly Item[], rawFocus: string | undefined): ProjectsPlace {
  if (!rawFocus) return { view: 'list' };
  const focus = rawFocus.replace(/^board:/, '');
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

/** Open projects, pinned first, then the most recently active; then finished ones. */
export function projectList(items: readonly Item[]): Item[] {
  const projects = items.filter((i) => i.kind === 'project');
  return [...initiativeOrder(items, projects.filter((p) => p.status === 'open')), ...projects.filter((p) => p.status !== 'open')];
}

/**
 * What a folder item holds, as the explorer lists it: sub-initiatives by folder name, then threads in
 * the order you put them (their `order:` on disk), so nothing jumps.
 */
export function folderChildren(items: readonly Item[], parentId: string | null): Item[] {
  const kids = childrenOf(items, parentId);
  return [...kids.filter((k) => k.kind === 'initiative').sort(byFolder), ...kids.filter((k) => k.kind === 'thread')];
}
