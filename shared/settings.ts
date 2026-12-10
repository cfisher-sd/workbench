import { isSystemSound, type SystemSound } from './calendar.ts';
import { defaultAgentSettings, normalizeAgentSettings, type AgentSettings } from './agents.ts';
import { defaultSlackSettings, normalizeSlackSettings, type SlackSettings } from './slack.ts';
import { cleanSite, DEFAULT_JIRA_SITE, type JiraSettings } from './jira.ts';
import { defaultLightPrefs, normalizeLightPrefs, type LightPrefs } from './lights.ts';
import { ALL_TABS, normalizeHidden, normalizeOrder } from './tabs.ts';
import type { TabId } from './types.ts';

export const SETTINGS_VERSION = 1;

export interface MeetingSettings {
  firstWarningMinutes: number;
  finalWarningMinutes: number;
  /** A macOS notification with each warning. */
  notifications: boolean;
  /** An alert sound with each warning, played by the server. */
  sound: boolean;
  firstSound: SystemSound;
  finalSound: SystemSound;
  /** 0–1. */
  volume: number;
  /** No sound or notification for meetings that start outside Mon–Fri 8 am–7 pm. */
  workHoursOnly: boolean;
}

export interface Settings {
  version: number;
  tabs: { order: TabId[]; hidden: TabId[] };
  lights: LightPrefs;
  meetings: MeetingSettings;
  calendar: { pollSeconds: number };
  jira: JiraSettings;
  agents: AgentSettings;
  slack: SlackSettings;
}

export function defaultMeetingSettings(): MeetingSettings {
  return {
    firstWarningMinutes: 10,
    finalWarningMinutes: 2,
    notifications: true,
    sound: true,
    firstSound: 'Glass',
    finalSound: 'Hero',
    volume: 0.6,
    workHoursOnly: true,
  };
}

export function defaultSettings(): Settings {
  return {
    version: SETTINGS_VERSION,
    tabs: { order: [...ALL_TABS], hidden: [] },
    lights: defaultLightPrefs(),
    meetings: defaultMeetingSettings(),
    calendar: { pollSeconds: 180 },
    jira: { site: DEFAULT_JIRA_SITE, email: '', pollSeconds: 180 },
    agents: defaultAgentSettings(),
    slack: defaultSlackSettings(),
  };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});

function int(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

export function normalizeMeetingSettings(raw: unknown): MeetingSettings {
  const r = obj(raw);
  const d = defaultMeetingSettings();
  return {
    firstWarningMinutes: int(r.firstWarningMinutes, 1, 60, d.firstWarningMinutes),
    finalWarningMinutes: int(r.finalWarningMinutes, 1, 60, d.finalWarningMinutes),
    notifications: bool(r.notifications, d.notifications),
    sound: bool(r.sound, d.sound),
    firstSound: isSystemSound(r.firstSound) ? r.firstSound : d.firstSound,
    finalSound: isSystemSound(r.finalSound) ? r.finalSound : d.finalSound,
    volume: typeof r.volume === 'number' && r.volume >= 0 && r.volume <= 1 ? r.volume : d.volume,
    workHoursOnly: bool(r.workHoursOnly, d.workHoursOnly),
  };
}

/** Whatever was saved, made whole: unknown keys dropped, missing ones filled with defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const r = obj(raw);
  const tabs = obj(r.tabs);
  return {
    version: SETTINGS_VERSION,
    tabs: { order: normalizeOrder(tabs.order), hidden: normalizeHidden(tabs.hidden) },
    lights: normalizeLightPrefs(r.lights),
    meetings: normalizeMeetingSettings(r.meetings),
    calendar: { pollSeconds: int(obj(r.calendar).pollSeconds, 60, 3600, 180) },
    jira: {
      site: cleanSite(obj(r.jira).site) ?? DEFAULT_JIRA_SITE,
      email: typeof obj(r.jira).email === 'string' && /^[^\s@]+@[^\s@]+$/.test((obj(r.jira).email as string).trim()) ? (obj(r.jira).email as string).trim() : '',
      pollSeconds: int(obj(r.jira).pollSeconds, 60, 3600, 180),
    },
    agents: normalizeAgentSettings(r.agents),
    slack: normalizeSlackSettings(r.slack),
  };
}
