import type { Health, LiveEvent } from '../../shared/api.ts';
import type { Lights } from '../../shared/lights.ts';
import type { Settings } from '../../shared/settings.ts';
import type { TabId } from '../../shared/types.ts';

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
  restart: () => request<{ ok: true }>('POST', '/api/restart', {}),
};

/** Follows /api/events; EventSource reconnects by itself after a restart. */
export function subscribe(onEvent: (e: LiveEvent) => void): () => void {
  const source = new EventSource('/api/events');
  source.onmessage = (m) => onEvent(JSON.parse(m.data as string) as LiveEvent);
  return () => source.close();
}
