import { useEffect, useState } from 'react';
import { isTabId } from '../../shared/tabs.ts';
import type { TabId } from '../../shared/types.ts';

export const SETTINGS_SECTIONS = ['tabs', 'lights', 'integrations', 'general'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SECTION_LABELS: Record<SettingsSection, string> = {
  tabs: 'Tabs',
  lights: 'Lights',
  integrations: 'Integrations',
  general: 'General',
};

export type Route = { kind: 'tab'; tab: TabId } | { kind: 'settings'; section: SettingsSection } | { kind: 'home' };

/** `#/calendar`, `#/settings/lights`. */
export function parseRoute(hash: string): Route {
  const [first, second] = hash.replace(/^#\/?/, '').split('/');
  if (first === 'settings') {
    const section = (SETTINGS_SECTIONS as readonly string[]).includes(second ?? '') ? (second as SettingsSection) : 'tabs';
    return { kind: 'settings', section };
  }
  return isTabId(first) ? { kind: 'tab', tab: first } : { kind: 'home' };
}

export function routeHash(r: Route): string {
  if (r.kind === 'settings') return `#/settings/${r.section}`;
  if (r.kind === 'tab') return `#/${r.tab}`;
  return '#/';
}

export function go(r: Route): void {
  window.location.hash = routeHash(r);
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
