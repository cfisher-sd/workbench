import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from './app.ts';
import { run } from './exec.ts';
import { dataDir, port, webDistDir } from './paths.ts';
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
  // A non-zero exit, so the LaunchAgent (KeepAlive on failure) starts it again.
  exit: () => process.exit(75),
  logger: true,
  notify: osascriptNotifier(run),
  play: afplayPlayer(run),
  background: true,
  // Agents' terminals run in the terminal host, so they keep going while Workbench restarts.
  ptyHost: { socket: path.join(DATA, 'pty.sock'), log: path.join(DATA, 'pty-host.log') },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}

// Loopback only: nothing on the network can reach it.
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`Workbench is running: http://localhost:${PORT}`);
