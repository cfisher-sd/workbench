import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from './app.ts';
import { checkCode } from './codeCheck.ts';
import { run } from './exec.ts';
import { appDir, dataDir, port, webDistDir } from './paths.ts';
import { osascriptNotifier } from './notify.ts';
import { KeychainSecrets } from './secrets.ts';
import { afplayPlayer } from './sound.ts';

const PORT = port();
const DATA = dataDir();
await mkdir(DATA, { recursive: true });

// Another Workbench already on this port: stop before reaching the terminal host. The host serves one
// server at a time, so connecting would take it away from the running one, which then loses its terminals.
const free = await new Promise<boolean>((resolve) => {
  const probe = net.createServer();
  probe.once('error', () => resolve(false));
  probe.listen({ host: '127.0.0.1', port: PORT }, () => probe.close(() => resolve(true)));
});
if (!free) {
  console.error(`Workbench is already running on port ${PORT}, so this one is stopping. Stop that one first to restart it.`);
  process.exit(1);
}

const { app } = await buildApp({
  port: PORT,
  dataDir: DATA,
  projectsDir: process.env.WORKBENCH_PROJECTS_DIR ?? path.join(os.homedir(), 'Workbench'),
  secrets: new KeychainSecrets(run),
  webDist: webDistDir(),
  launchd: process.env.WORKBENCH_LAUNCHD === '1',
  // Under the LaunchAgent, a non-zero exit, so it (KeepAlive on failure) starts it again. Otherwise it
  // starts its own replacement: it closes (freeing the port), starts a copy of itself on its own, and exits.
  exit: () => (process.env.WORKBENCH_LAUNCHD === '1' ? process.exit(75) : void respawn()),
  checkCode: () => checkCode(appDir(), run),
  logger: true,
  notify: osascriptNotifier(run),
  play: afplayPlayer(run),
  background: true,
  // Agents' terminals run in the terminal host, so they keep going while Workbench restarts.
  ptyHost: { socket: path.join(DATA, 'pty.sock'), log: path.join(DATA, 'pty-host.log') },
});

/** Restarts without the LaunchAgent: the copy outlives this process and whatever started it, logging to server.log. */
async function respawn(): Promise<void> {
  await shut();
  const log = openSync(path.join(DATA, 'server.log'), 'a');
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', log, log] });
  child.unref();
  process.exit(0);
}

/**
 * Closes the server, waiting at most a second and a half: the page's event stream and terminals never end
 * by themselves, and a server still waiting on them answers nothing yet keeps the page attached to it.
 * The port is free as soon as closing starts.
 */
async function shut(): Promise<void> {
  const closed = app.close().catch((err: unknown) => console.error('Closing failed', err));
  await Promise.race([closed, new Promise((r) => setTimeout(r, 1500))]);
  app.server.closeAllConnections();
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void shut().then(() => process.exit(0));
  });
}

// Loopback only: nothing on the network can reach it.
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`Workbench is running: http://localhost:${PORT}`);
