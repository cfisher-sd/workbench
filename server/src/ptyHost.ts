// The terminal host: a small process of its own that runs sessions' terminals (Claude Code), so they keep
// going when the Workbench server restarts. The server starts it if it isn't running and talks to it over
// a Unix socket (only one server at a time). Each terminal's output goes to the server while one is
// connected; the screen is always kept here, so a server that (re)connects gets it whole. It quits once
// it has no terminals and no server for a while. Run: node ptyHost.ts <socket path>

import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import { hostCode, lines, type FromHost, type ToHost } from './ptyProtocol.ts';
import { Term, type TermMeta } from './term.ts';

const sock = process.argv[2];
if (!sock) {
  console.error('usage: ptyHost.ts <socket>');
  process.exit(2);
}
const CODE = hostCode();
const IDLE_MS = 30_000;

const terms = new Map<string, { term: Term; meta: TermMeta }>();
/** Terminals that ended while no server was connected, told to the next one. */
const exited: { id: string; code: number }[] = [];
let client: net.Socket | null = null;

const send = (m: FromHost) => {
  if (client && !client.destroyed) client.write(`${JSON.stringify(m)}\n`);
};

function handle(m: ToHost): void {
  switch (m.op) {
    case 'hello':
      send({ ev: 'hello', req: m.req, code: CODE, terms: [...terms].map(([id, t]) => ({ id, meta: t.meta })), exited: exited.splice(0) });
      return;
    case 'spawn': {
      if (terms.has(m.id)) return;
      try {
        const term = new Term(
          m.opts,
          (data) => send({ ev: 'data', id: m.id, data }),
          (code) => {
            terms.delete(m.id);
            if (client) send({ ev: 'exit', id: m.id, code });
            else exited.push({ id: m.id, code });
            idle();
          },
        );
        terms.set(m.id, { term, meta: m.meta });
      } catch (err) {
        console.error(`spawn ${m.id}:`, err);
        send({ ev: 'exit', id: m.id, code: 127 });
      }
      return;
    }
    case 'snapshot':
      send({ ev: 'snapshot', req: m.req, data: terms.get(m.id)?.term.snapshot() ?? null });
      return;
    case 'write':
      terms.get(m.id)?.term.proc.write(m.data);
      return;
    case 'resize':
      terms.get(m.id)?.term.resize(m.cols, m.rows);
      return;
    case 'signal':
      terms.get(m.id)?.term.proc.kill(m.signal);
      return;
    case 'quit':
      // Only when nothing would be lost.
      if (terms.size === 0) quit();
      return;
  }
}

let idleTimer: NodeJS.Timeout | null = null;
function idle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (terms.size === 0 && !client) idleTimer = setTimeout(() => terms.size === 0 && !client && quit(), IDLE_MS);
}

function quit(): void {
  server.close();
  try {
    unlinkSync(sock!);
  } catch {
    // Gone already.
  }
  process.exit(0);
}

const server = net.createServer((conn) => {
  // A newer server replaces an older connection (the old server is gone or going).
  client?.destroy();
  client = conn;
  idle();
  conn.on('data', lines<ToHost>(handle));
  conn.on('error', () => undefined);
  conn.on('close', () => {
    if (client === conn) client = null;
    idle();
  });
});

if (existsSync(sock)) unlinkSync(sock);
server.listen(sock, () => {
  chmodSync(sock, 0o600);
  idle();
});
process.on('SIGHUP', () => undefined);
