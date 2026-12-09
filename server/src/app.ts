import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Health } from '../../shared/api.ts';
import type { TabSignal } from '../../shared/lights.ts';
import { isTabId } from '../../shared/tabs.ts';
import { EventHub } from './events.ts';
import { LightsService } from './lights.ts';
import { checkSecrets, type SecretStore } from './secrets.ts';
import { registerGuards } from './security.ts';
import { SettingsStore } from './settings.ts';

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
}

export interface App {
  app: FastifyInstance;
  lights: LightsService;
  hub: EventHub;
}

/** Test lights' keys and reason, so clearing them leaves real sources' alone. */
const TEST_KEY = 'test-';
const TEST_RED = 'Test: something critical';

export async function buildApp(opts: AppOptions): Promise<App> {
  const app = Fastify({ logger: opts.logger ?? false });
  registerGuards(app, opts.port);

  const hub = new EventHub();
  const settings = await SettingsStore.load(opts.dataDir);
  const lights = await LightsService.load(
    opts.dataDir,
    () => settings.get().lights,
    (l) => hub.publish({ type: 'lights', lights: l }),
  );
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

  return { app, lights, hub };
}
