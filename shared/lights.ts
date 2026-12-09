// Sidebar lights. Each tab's light is off, steady green (something new to look at) or flashing red
// (critical). The server works them out and pushes them; the sidebar only draws them.
//
// Green is "new since your last visit": every reason has a key, and opening the tab acknowledges the
// keys lit at that moment. Red stays on for as long as its condition holds.

import { ALL_TABS, isTabId } from './tabs.ts';
import type { TabId } from './types.ts';

/** Acknowledged keys kept per tab; the oldest go first. */
export const MAX_ACKED = 500;

/** A tab's light. Each side is the reason it is lit, or null when it is not. */
export interface TabLight {
  green: string | null;
  red: string | null;
}

export type Lights = Record<TabId, TabLight>;

export type LightLevel = 'off' | 'green' | 'red';

/** Red wins over green. */
export function lightLevel(light: TabLight | undefined): LightLevel {
  if (light?.red) {
    return 'red';
  }
  return light?.green ? 'green' : 'off';
}

export function offLights(): Lights {
  return Object.fromEntries(ALL_TABS.map((t) => [t, { green: null, red: null }])) as Lights;
}

export type LightPrefs = Record<TabId, { green: boolean; red: boolean }>;

/** Every light on. */
export function defaultLightPrefs(): LightPrefs {
  return Object.fromEntries(ALL_TABS.map((t) => [t, { green: true, red: true }])) as LightPrefs;
}

/** Saved switches over the defaults; anything that isn't a tab or a boolean keeps the default. */
export function normalizeLightPrefs(raw: unknown): LightPrefs {
  const out = defaultLightPrefs();
  if (typeof raw !== 'object' || raw === null) {
    return out;
  }
  for (const [tab, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isTabId(tab) || typeof value !== 'object' || value === null) {
      continue;
    }
    const v = value as Record<string, unknown>;
    if (typeof v.green === 'boolean') {
      out[tab].green = v.green;
    }
    if (typeof v.red === 'boolean') {
      out[tab].red = v.red;
    }
  }
  return out;
}

/** One reason a tab could light green. */
export interface GreenItem {
  key: string;
  /** Read out in the light's tooltip, e.g. "Standup in 12 min". */
  text: string;
}

/** What a source says about its tab. */
export interface TabSignal {
  green: GreenItem[];
  red: string | null;
}

export type Signals = Record<TabId, TabSignal>;
export type Acked = Record<TabId, string[]>;

export function emptySignals(): Signals {
  return Object.fromEntries(ALL_TABS.map((t): [TabId, TabSignal] => [t, { green: [], red: null }])) as Signals;
}

export function emptyAcked(): Acked {
  return Object.fromEntries(ALL_TABS.map((t): [TabId, string[]] => [t, []])) as Acked;
}

/** "Standup in 12 min", or "Standup in 12 min and 2 more". */
function greenReason(items: readonly GreenItem[]): string | null {
  const [first] = items;
  if (!first) {
    return null;
  }
  return items.length === 1 ? first.text : `${first.text} and ${items.length - 1} more`;
}

/** Each tab's light from its signal, less what was acknowledged and what Settings turned off. */
export function computeLights(signals: Signals, acked: Acked, prefs: LightPrefs): Lights {
  const out = offLights();
  for (const tab of ALL_TABS) {
    const seen = new Set(acked[tab]);
    const unseen = signals[tab].green.filter((g) => !seen.has(g.key));
    out[tab] = {
      green: prefs[tab].green ? greenReason(unseen) : null,
      red: prefs[tab].red ? signals[tab].red : null,
    };
  }
  return out;
}

/** The tab's acknowledged keys once its current green items are seen, newest last, capped. */
export function acknowledge(previous: readonly string[], signal: TabSignal): string[] {
  const keys = signal.green.map((g) => g.key);
  const merged = [...previous.filter((k) => !keys.includes(k)), ...keys];
  return merged.slice(-MAX_ACKED);
}

export function normalizeAcked(raw: unknown): Acked {
  const out = emptyAcked();
  if (typeof raw !== 'object' || raw === null) {
    return out;
  }
  for (const [tab, keys] of Object.entries(raw as Record<string, unknown>)) {
    if (isTabId(tab) && Array.isArray(keys)) {
      out[tab] = keys.filter((k): k is string => typeof k === 'string').slice(-MAX_ACKED);
    }
  }
  return out;
}
