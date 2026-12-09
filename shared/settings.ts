import { defaultLightPrefs, normalizeLightPrefs, type LightPrefs } from './lights.ts';
import { ALL_TABS, normalizeHidden, normalizeOrder } from './tabs.ts';
import type { TabId } from './types.ts';

export const SETTINGS_VERSION = 1;

export interface Settings {
  version: number;
  tabs: { order: TabId[]; hidden: TabId[] };
  lights: LightPrefs;
}

export function defaultSettings(): Settings {
  return { version: SETTINGS_VERSION, tabs: { order: [...ALL_TABS], hidden: [] }, lights: defaultLightPrefs() };
}

/** Whatever was saved, made whole: unknown keys dropped, missing ones filled with defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const tabs = typeof r.tabs === 'object' && r.tabs !== null ? (r.tabs as Record<string, unknown>) : {};
  return {
    version: SETTINGS_VERSION,
    tabs: { order: normalizeOrder(tabs.order), hidden: normalizeHidden(tabs.hidden) },
    lights: normalizeLightPrefs(r.lights),
  };
}
