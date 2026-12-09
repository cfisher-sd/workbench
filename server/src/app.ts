import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Health } from '../../shared/api.ts';
import type { TabSignal } from '../../shared/lights.ts';
import { isTabId } from '../../shared/tabs.ts';
import { CalendarService, calendarGreen } from './calendar.ts';
import { EventHub } from './events.ts';
import { ItemError, ItemStore, tasksGreen } from './items.ts';
import { GoogleAuth, googleRedirectUri } from './google.ts';
import { MeetingWatcher } from './meetingWatcher.ts';
import type { Notifier } from './notify.ts';
import type { SoundPlayer } from './sound.ts';
import { LightsService } from './lights.ts';
import { checkSecrets, type SecretStore } from './secrets.ts';
import { registerGuards } from './security.ts';
import { SettingsStore } from './settings.ts';
import { WorkItemError, WorkItemStore } from './workItems.ts';

export const VERSION = '0.1.0';

export interface AppOptions {
  port: number;
  dataDir: string;
  secrets: SecretStore;
  /** The built web bundle; a missing folder serves a page saying how to build it. */
  webDist: string;
  /** Started by the LaunchAgent, which restarts it when it exits with an error code. */
  launchd: boolean;
  /** Called by POST /api/restart after the answer is sent. */
  exit?: () => void;
  logger?: boolean;
  /** Sends a macOS notification. Tests pass a fake. */
  notify?: Notifier;
  /** Plays an alert sound. Tests pass a fake. */
  play?: SoundPlayer;
  /** Talks to Google. Tests pass a fake. */
  fetchImpl?: typeof fetch;
  /** Polls the calendar and watches for meetings. Off in tests, which drive them by hand. */
  background?: boolean;
}

export interface App {
  app: FastifyInstance;
  lights: LightsService;
  hub: EventHub;
  workItems: WorkItemStore;
  items: ItemStore;
  calendar: CalendarService;
  watcher: MeetingWatcher;
  google: GoogleAuth;
}

/** Test lights' keys and reason, so clearing them leaves real sources' alone. */
const TEST_KEY = 'test-';
const TEST_RED = 'Test: something critical';

export async function buildApp(opts: AppOptions): Promise<App> {
  // Logs leave out query strings: the Google callback's carries a sign-in code.
  const app = Fastify({
    logger: opts.logger ? { serializers: { req: (req) => ({ method: req.method, url: req.url.split('?')[0] }) } } : false,
  });
  registerGuards(app, opts.port);

  const hub = new EventHub();
  const settings = await SettingsStore.load(opts.dataDir);
  const lights = await LightsService.load(
    opts.dataDir,
    () => settings.get().lights,
    (l) => hub.publish({ type: 'lights', lights: l }),
  );
  const workItems = await WorkItemStore.load(opts.dataDir, (items) => hub.publish({ type: 'workItems', items }));
  const updateTasksLight = () => lights.setSignal('tasks', { green: tasksGreen(items.list(), new Date()), red: null });
  const items = await ItemStore.load(opts.dataDir, (list) => {
    hub.publish({ type: 'items', items: list });
    updateTasksLight();
  });
  updateTasksLight();
  const google = new GoogleAuth({ secrets: opts.secrets, redirectUri: googleRedirectUri(opts.port), fetchImpl: opts.fetchImpl });
  const updateCalendarLight = () => lights.setSignal('calendar', { green: calendarGreen(calendar.live(), Date.now()), red: null });
  const calendar = CalendarService.google(
    google,
    () => settings.get(),
    (state) => {
      hub.publish({ type: 'calendar', calendar: state });
      updateCalendarLight();
    },
    opts.fetchImpl,
  );
  const watcher = new MeetingWatcher({
    dataDir: opts.dataDir,
    meetings: () => calendar.live(),
    settings: () => settings.get().meetings,
    publishWarning: (warning) => hub.publish({ type: 'meetingWarning', warning }),
    publishAlerts: (alerts) => hub.publish({ type: 'alerts', alerts }),
    notify: opts.notify ?? (async () => {}),
    play: opts.play ?? (async () => {}),
  });
  await watcher.load();
  let lightTimer: NodeJS.Timeout | null = null;
  if (opts.background) {
    calendar.start();
    watcher.start();
    lightTimer = setInterval(() => {
      updateCalendarLight();
      updateTasksLight();
    }, 30_000);
  }
  app.addHook('onClose', async () => {
    calendar.stop();
    watcher.stop();
    if (lightTimer) clearInterval(lightTimer);
  });
  const startedAt = new Date().toISOString();
  let testCount = 0;

  app.addHook('onClose', async () => hub.closeAll());

  app.get('/api/health', async (): Promise<Health> => ({
    ok: true,
    version: VERSION,
    port: opts.port,
    dataDir: opts.dataDir,
    launchd: opts.launchd,
    startedAt,
  }));

  app.get('/api/settings', async () => settings.get());

  app.put('/api/settings', async (req) => {
    const saved = await settings.save(req.body);
    hub.publish({ type: 'settings', settings: saved });
    lights.changed();
    return saved;
  });

  app.get('/api/lights', async () => lights.current());

  app.post<{ Params: { tab: string } }>('/api/lights/:tab/ack', async (req, reply) => {
    if (!isTabId(req.params.tab)) {
      return reply.code(404).send({ error: 'No such tab' });
    }
    await lights.ack(req.params.tab);
    return lights.current();
  });

  // Settings → Lights' test buttons, until real sources light the tabs.
  app.post<{ Body: { tab?: unknown; level?: unknown } }>('/api/lights/test', async (req, reply) => {
    const { tab, level } = req.body ?? {};
    if (!isTabId(tab) || (level !== 'green' && level !== 'red')) {
      return reply.code(400).send({ error: 'Need a tab and a level of green or red' });
    }
    const s = lights.signal(tab);
    testCount += 1;
    const next: TabSignal =
      level === 'green'
        ? { ...s, green: [...s.green, { key: `${TEST_KEY}${Date.now()}-${testCount}`, text: `Test light ${testCount}` }] }
        : { ...s, red: TEST_RED };
    lights.setSignal(tab, next);
    return lights.current();
  });

  app.delete('/api/lights/test', async () => {
    for (const tab of Object.keys(lights.current())) {
      if (isTabId(tab)) {
        const s = lights.signal(tab);
        lights.setSignal(tab, { green: s.green.filter((g) => !g.key.startsWith(TEST_KEY)), red: s.red === TEST_RED ? null : s.red });
      }
    }
    return lights.current();
  });

  // Workshop: work items for improving Workbench itself.
  app.setErrorHandler(async (err, _req, reply) => {
    if (err instanceof WorkItemError || err instanceof ItemError) {
      return reply.code(err.status).send({ error: err.message });
    }
    const e = err as { statusCode?: number; message?: string };
    return reply.code(e.statusCode ?? 500).send({ error: e.message ?? 'Server error' });
  });

  app.get('/api/work-items', async () => workItems.list());

  app.post<{ Body: { title?: string; details?: string; page?: string | null } }>('/api/work-items', async (req) => workItems.add(req.body ?? {}));

  app.put<{ Params: { id: string }; Body: { title?: string; details?: string; status?: 'open' | 'done' } }>('/api/work-items/:id', async (req) => {
    const { title, details, status } = req.body ?? {};
    return workItems.update(req.params.id, { title, details, status });
  });

  app.post<{ Params: { id: string }; Body: { delta?: unknown } }>('/api/work-items/:id/move', async (req, reply) => {
    const delta = req.body?.delta;
    if (typeof delta !== 'number' || !Number.isInteger(delta)) {
      return reply.code(400).send({ error: 'Need a whole-number delta.' });
    }
    await workItems.move(req.params.id, delta);
    return workItems.list();
  });

  app.delete<{ Params: { id: string } }>('/api/work-items/:id', async (req) => {
    await workItems.remove(req.params.id);
    return { ok: true };
  });

  // ---------- calendar and meetings ----------
  app.get('/api/calendar', async () => calendar.get());
  app.post('/api/calendar/refresh', async () => {
    await calendar.refresh();
    return calendar.get();
  });

  app.get('/api/meetings/alerts', async () => watcher.alerts());
  app.post<{ Body: { key?: unknown } }>('/api/meetings/dismiss', async (req, reply) => {
    if (typeof req.body?.key !== 'string') return reply.code(400).send({ error: 'Need a warning key.' });
    try {
      await watcher.dismiss(req.body.key);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return watcher.alerts();
  });
  app.post<{ Body: { occurrence?: unknown; minutes?: unknown } }>('/api/meetings/snooze', async (req, reply) => {
    const { occurrence, minutes } = req.body ?? {};
    if (typeof occurrence !== 'string' || typeof minutes !== 'number') return reply.code(400).send({ error: 'Need an occurrence and minutes.' });
    try {
      await watcher.snooze(occurrence, Date.now() + minutes * 60_000);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return watcher.alerts();
  });
  app.post<{ Body: { occurrence?: unknown } }>('/api/meetings/join', async (req, reply) => {
    if (typeof req.body?.occurrence !== 'string') return reply.code(400).send({ error: 'Need an occurrence.' });
    try {
      await watcher.join(req.body.occurrence);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return watcher.alerts();
  });
  app.post('/api/meetings/test-warning', async () => {
    await watcher.test();
    return { ok: true };
  });
  app.post<{ Body: { level?: unknown } }>('/api/meetings/test-sound', async (req, reply) => {
    const level = req.body?.level;
    if (level !== 'first' && level !== 'final') return reply.code(400).send({ error: 'Level must be first or final.' });
    const s = settings.get().meetings;
    await (opts.play ?? (async () => {}))(level === 'first' ? s.firstSound : s.finalSound, s.volume);
    return { ok: true };
  });

  // ---------- Google sign-in ----------
  app.get('/api/google/status', async () => google.status());
  app.post<{ Body: { fileText?: unknown } }>('/api/google/client', async (req, reply) => {
    if (typeof req.body?.fileText !== 'string') return reply.code(400).send({ error: 'Need the client file’s text.' });
    try {
      return await google.importClient(req.body.fileText);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.delete('/api/google/client', async () => {
    const s = await google.removeClient();
    void calendar.refresh();
    return s;
  });
  app.post('/api/google/signin', async (_req, reply) => {
    try {
      return { url: await google.startSignIn() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.post('/api/google/signout', async () => {
    const s = await google.signOut();
    void calendar.refresh();
    return s;
  });
  app.post('/api/google/test', async () => {
    await calendar.refresh();
    const c = calendar.get();
    if (c.error) return { ok: false, message: c.error };
    if (c.kind !== 'live') return { ok: false, message: 'Not signed in to Google yet.' };
    return { ok: true, message: `The Calendar API works: ${c.items.length} events from yesterday through next week${c.calendarName ? ` on ${c.calendarName}` : ''}.` };
  });
  // Google sends the browser here after consent. `state` ties it to a sign-in this server started, and
  // the code is useless without that sign-in's PKCE verifier.
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/oauth/google/callback', async (req, reply) => {
    void reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').type('text/html; charset=utf-8');
    try {
      await google.finishSignIn(req.query);
      void calendar.refresh();
      return reply.send(signInPage(true, 'Signed in to Google. Workbench can read your calendar now. You can close this tab.'));
    } catch (err) {
      return reply.code(400).send(signInPage(false, (err as Error).message));
    }
  });

  // ---------- initiatives and tasks ----------
  app.get('/api/items', async () => items.list());
  app.post<{ Body: Record<string, unknown> }>('/api/items', async (req) => items.add((req.body ?? {}) as never));
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/items/:id', async (req) => {
    const b = req.body ?? {};
    return items.update(req.params.id, {
      kind: b.kind as never,
      title: b.title as never,
      notes: b.notes as never,
      status: b.status as never,
      parentId: b.parentId as never,
      due: b.due as never,
      pinned: b.pinned as never,
    });
  });
  app.post<{ Params: { id: string }; Body: { delta?: unknown } }>('/api/items/:id/move', async (req, reply) => {
    const delta = req.body?.delta;
    if (typeof delta !== 'number' || !Number.isInteger(delta)) return reply.code(400).send({ error: 'Need a whole-number delta.' });
    await items.move(req.params.id, delta);
    return items.list();
  });
  app.delete<{ Params: { id: string } }>('/api/items/:id', async (req) => {
    await items.remove(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: unknown }>('/api/items/:id/links', async (req) => items.addLink(req.params.id, req.body));
  app.delete<{ Params: { id: string; linkId: string } }>('/api/items/:id/links/:linkId', async (req) => items.removeLink(req.params.id, req.params.linkId));

  app.post('/api/secrets/check', async () => checkSecrets(opts.secrets));

  app.post('/api/restart', async (_req, reply) => {
    if (!opts.launchd) {
      return reply.code(409).send({ error: 'Restart only works when Workbench runs from its LaunchAgent. Stop and start it by hand.' });
    }
    reply.raw.once('finish', () => setTimeout(() => opts.exit?.(), 100));
    return { ok: true };
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    reply.raw.write(`data: ${JSON.stringify({ type: 'lights', lights: lights.current() })}\n\n`);
    hub.add(reply.raw);
    // A comment every 25s keeps idle connections from being dropped.
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => clearInterval(ping));
  });

  if (existsSync(path.join(opts.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: opts.webDist });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/html')
        .send('<!doctype html><title>Workbench</title><p>The web UI isn’t built yet. Run <code>npm run build</code>, then reload.</p>'),
    );
  }

  app.setNotFoundHandler(async (req, reply) => {
    return reply.code(404).send({ error: `Not found: ${req.method} ${req.url}` });
  });

  return { app, lights, hub, workItems, items, calendar, watcher, google };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function signInPage(ok: boolean, message: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Workbench · Google sign-in</title>
<body style="font:16px -apple-system,system-ui,sans-serif;background:#1b1714;color:#ece4d8;padding:48px;max-width:640px">
<h1 style="color:${ok ? '#5fd38a' : '#ff6a5f'}">${ok ? 'Signed in to Google' : 'Google sign-in failed'}</h1>
<p>${escapeHtml(message)}</p></body>`;
}
