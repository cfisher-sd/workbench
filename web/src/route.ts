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

export type Route = { kind: 'tab'; tab: TabId; focus?: string } | { kind: 'settings'; section: SettingsSection } | { kind: 'home' };

/** `#/calendar`, `#/settings/lights`. */
export function parseRoute(hash: string): Route {
  const [first, second] = hash.replace(/^#\/?/, '').split('/');
  if (first === 'settings') {
    const section = (SETTINGS_SECTIONS as readonly string[]).includes(second ?? '') ? (second as SettingsSection) : 'tabs';
    return { kind: 'settings', section };
  }
  if (!isTabId(first)) return { kind: 'home' };
  return second ? { kind: 'tab', tab: first, focus: decodeURIComponent(second) } : { kind: 'tab', tab: first };
}

export function routeHash(r: Route): string {
  if (r.kind === 'settings') return `#/settings/${r.section}`;
  if (r.kind === 'tab') return r.focus ? `#/${r.tab}/${encodeURIComponent(r.focus)}` : `#/${r.tab}`;
  return '#/';
}

/** "Calendar", "Settings → Lights": where a quick-added work item came from. */
export function routeLabel(r: Route, tabLabels: Record<TabId, string>): string | null {
  if (r.kind === 'settings') return `Settings → ${SECTION_LABELS[r.section]}`;
  if (r.kind === 'tab') return tabLabels[r.tab];
  return null;
}

export function go(r: Route): void {
  window.location.hash = routeHash(r);
}

/** Shows an item on the Projects tab: its project, with it selected in the explorer and inspector. */
export function showItem(id: string): void {
  go({ kind: 'tab', tab: 'projects', focus: id });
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
