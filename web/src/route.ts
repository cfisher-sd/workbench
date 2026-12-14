import { useEffect, useState } from 'react';
import { isTabId } from '../../shared/tabs.ts';
import type { TabId } from '../../shared/types.ts';

export const SETTINGS_SECTIONS = ['tabs', 'lights', 'integrations', 'meetings', 'agents', 'data', 'general'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SECTION_LABELS: Record<SettingsSection, string> = {
  tabs: 'Tabs',
  lights: 'Lights',
  integrations: 'Integrations',
  meetings: 'Meetings',
  agents: 'Agents',
  data: 'Data',
  general: 'General',
};

/** A view inside the focused item, after it in the hash: a project's work queue (`#/projects/<id>/queue`). */
export type SubView = 'queue';

export type Route = { kind: 'tab'; tab: TabId; focus?: string; view?: SubView } | { kind: 'settings'; section: SettingsSection } | { kind: 'home' };

/** `#/calendar`, `#/settings/lights`, `#/projects/<id>/queue`. */
export function parseRoute(hash: string): Route {
  const [first, second, third] = hash.replace(/^#\/?/, '').split('/');
  if (first === 'settings') {
    const section = (SETTINGS_SECTIONS as readonly string[]).includes(second ?? '') ? (second as SettingsSection) : 'tabs';
    return { kind: 'settings', section };
  }
  if (!isTabId(first)) return { kind: 'home' };
  if (!second) return { kind: 'tab', tab: first };
  const focus = decodeURIComponent(second);
  return third === 'queue' ? { kind: 'tab', tab: first, focus, view: 'queue' } : { kind: 'tab', tab: first, focus };
}

export function routeHash(r: Route): string {
  if (r.kind === 'settings') return `#/settings/${r.section}`;
  if (r.kind === 'tab') return r.focus ? `#/${r.tab}/${encodeURIComponent(r.focus)}${r.view ? `/${r.view}` : ''}` : `#/${r.tab}`;
  return '#/';
}

export function go(r: Route): void {
  window.location.hash = routeHash(r);
}

/** Shows an item on the Projects tab: its project, with it selected in the explorer and inspector. */
export function showItem(id: string): void {
  go({ kind: 'tab', tab: 'projects', focus: id });
}

/** Opens a project's work queue: the project, with its queue view in the inspector. */
export function showQueue(projectId: string): void {
  go({ kind: 'tab', tab: 'projects', focus: projectId, view: 'queue' });
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
