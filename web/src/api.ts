import type { Health, LiveEvent } from '../../shared/api.ts';
import type { CalendarState, GoogleStatus } from '../../shared/calendar.ts';
import type { AlertState } from '../../shared/meetings.ts';
import type { Lights } from '../../shared/lights.ts';
import type { Settings } from '../../shared/settings.ts';
import type { Item, ItemDraft, ItemPatch, LinkDraft } from '../../shared/items.ts';
import type { JiraState } from '../../shared/jira.ts';

export interface DataInfo {
  file: string;
  size: number;
  schema: number;
  backupDir: string;
  backups: { name: string; size: number; at: string }[];
}
import type { TabId } from '../../shared/types.ts';
import type { WorkItem, WorkItemDraft, WorkItemPatch } from '../../shared/workItems.ts';

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `${method} ${url} failed (${res.status})`);
  }
  return data;
}

export const api = {
  health: () => request<Health>('GET', '/api/health'),
  settings: () => request<Settings>('GET', '/api/settings'),
  saveSettings: (s: Settings) => request<Settings>('PUT', '/api/settings', s),
  lights: () => request<Lights>('GET', '/api/lights'),
  ackLight: (tab: TabId) => request<Lights>('POST', `/api/lights/${tab}/ack`, {}),
  testLight: (tab: TabId, level: 'green' | 'red') => request<Lights>('POST', '/api/lights/test', { tab, level }),
  clearTestLights: () => request<Lights>('DELETE', '/api/lights/test'),
  checkSecrets: () => request<{ ok: boolean; error?: string }>('POST', '/api/secrets/check', {}),
  workItems: () => request<WorkItem[]>('GET', '/api/work-items'),
  addWorkItem: (d: WorkItemDraft) => request<WorkItem>('POST', '/api/work-items', d),
  updateWorkItem: (id: string, p: WorkItemPatch) => request<WorkItem>('PUT', `/api/work-items/${encodeURIComponent(id)}`, p),
  moveWorkItem: (id: string, delta: number) => request<WorkItem[]>('POST', `/api/work-items/${encodeURIComponent(id)}/move`, { delta }),
  deleteWorkItem: (id: string) => request<{ ok: true }>('DELETE', `/api/work-items/${encodeURIComponent(id)}`),
  calendar: () => request<CalendarState>('GET', '/api/calendar'),
  refreshCalendar: () => request<CalendarState>('POST', '/api/calendar/refresh', {}),
  alerts: () => request<AlertState>('GET', '/api/meetings/alerts'),
  dismissWarning: (key: string) => request<AlertState>('POST', '/api/meetings/dismiss', { key }),
  snooze: (occurrence: string, minutes: number) => request<AlertState>('POST', '/api/meetings/snooze', { occurrence, minutes }),
  join: (occurrence: string) => request<AlertState>('POST', '/api/meetings/join', { occurrence }),
  testWarning: () => request<{ ok: true }>('POST', '/api/meetings/test-warning', {}),
  testSound: (level: 'first' | 'final') => request<{ ok: true }>('POST', '/api/meetings/test-sound', { level }),
  googleStatus: () => request<GoogleStatus>('GET', '/api/google/status'),
  importGoogleClient: (fileText: string) => request<GoogleStatus>('POST', '/api/google/client', { fileText }),
  removeGoogleClient: () => request<GoogleStatus>('DELETE', '/api/google/client'),
  googleSignIn: () => request<{ url: string }>('POST', '/api/google/signin', {}),
  googleSignOut: () => request<GoogleStatus>('POST', '/api/google/signout', {}),
  googleTest: () => request<{ ok: boolean; message: string }>('POST', '/api/google/test', {}),
  items: () => request<Item[]>('GET', '/api/items'),
  addItem: (d: ItemDraft) => request<Item>('POST', '/api/items', d),
  updateItem: (id: string, p: ItemPatch) => request<Item>('PUT', `/api/items/${encodeURIComponent(id)}`, p),
  moveItem: (id: string, delta: number) => request<Item[]>('POST', `/api/items/${encodeURIComponent(id)}/move`, { delta }),
  deleteItem: (id: string) => request<{ ok: true }>('DELETE', `/api/items/${encodeURIComponent(id)}`),
  addLink: (id: string, link: LinkDraft) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/links`, link),
  removeLink: (id: string, linkId: string) => request<Item>('DELETE', `/api/items/${encodeURIComponent(id)}/links/${encodeURIComponent(linkId)}`),
  clearFlag: (id: string) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/flag/clear`, {}),
  jira: () => request<JiraState>('GET', '/api/jira'),
  syncJira: () => request<JiraState>('POST', '/api/jira/sync', {}),
  jiraCredentials: () => request<{ site: string; email: string; tokenSaved: boolean }>('GET', '/api/jira/credentials'),
  saveJiraCredentials: (c: { site: string; email: string; token?: string }) => request<{ ok: true; tokenSaved: boolean }>('PUT', '/api/jira/credentials', c),
  disconnectJira: () => request<{ ok: true }>('DELETE', '/api/jira/credentials'),
  testJira: () => request<{ ok: boolean; message: string }>('POST', '/api/jira/test', {}),
  dismissTicket: (key: string) => request<JiraState>('POST', '/api/jira/dismiss', { key }),
  ingestTicket: (key: string, to: { kind: 'task' | 'initiative'; parentId?: string | null } | { itemId: string }) => request<Item>('POST', '/api/jira/ingest', { key, ...to }),
  sortTickets: (keys: string[]) => request<{ filed: number; errors: string[] }>('POST', '/api/jira/sort', { keys }),
  dataInfo: () => request<DataInfo>('GET', '/api/data'),
  backUp: () => request<DataInfo>('POST', '/api/data/backup', {}),
  restart: () => request<{ ok: true }>('POST', '/api/restart', {}),
};

/** Follows /api/events; EventSource reconnects by itself after a restart. */
export function subscribe(onEvent: (e: LiveEvent) => void): () => void {
  const source = new EventSource('/api/events');
  source.onmessage = (m) => onEvent(JSON.parse(m.data as string) as LiveEvent);
  return () => source.close();
}
