// The Workbench server's side of the terminal host (ptyHost.ts): sessions' terminals run there, so they
// survive the server restarting. `connect()` reaches the host, starting it if it isn't running, and
// learns which terminals are still going (to take back) and which ended while the server was away.

import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostCode, lines, type FromHost, type ToHost } from './ptyProtocol.ts';
import type { Listener, SpawnOptions, TermMeta, Terminals } from './term.ts';

const HOST_SCRIPT = fileURLToPath(new URL('./ptyHost.ts', import.meta.url));

export class HostTerminals implements Terminals {
  private conn: net.Socket | null = null;
  private readonly running = new Map<string, TermMeta>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly waiting = new Map<number, (m: FromHost) => void>();
  private nextReq = 1;
  private exited: (id: string, code: number) => void = () => undefined;
  /** Exits reported before onExit was given a handler. */
  private pendingExits: { id: string; code: number }[] | null = [];
  private closing = false;
  private readonly sock: string;
  private readonly log: string | null;

  /** `sock`: the host's Unix socket. `log`: where a host this starts writes its output. */
  constructor(sock: string, log: string | null = null) {
    this.sock = sock;
    this.log = log;
  }

  /** Reaches the host (starting it if needed), replacing one from older code if it has no terminals. */
  async connect(): Promise<void> {
    let conn = await this.dial();
    if (!conn) {
      this.launch();
      conn = await this.dial(10_000);
      if (!conn) throw new Error(`The terminal host didn't start (socket ${this.sock}).`);
    }
    let hello = await this.greet(conn);
    if (hello.code !== hostCode() && hello.terms.length === 0) {
      // Older code with nothing running: swap it for this build's.
      this.write1(conn, { op: 'quit' });
      conn.destroy();
      await this.gone();
      this.launch();
      conn = await this.dial(10_000);
      if (!conn) throw new Error(`The terminal host didn't restart (socket ${this.sock}).`);
      hello = await this.greet(conn);
    }
    for (const t of hello.terms) this.running.set(t.id, t.meta);
    for (const e of hello.exited) this.reportExit(e.id, e.code);
  }

  private launch(): void {
    const out = this.log ? openSync(this.log, 'a') : 'ignore';
    // Through a shell that backgrounds it and exits, so the host isn't the server's child: whatever stops
    // the server by its process tree (a supervisor, a task runner) leaves the host and its terminals running.
    const child = spawn('/bin/sh', ['-c', '"$0" "$@" &', process.execPath, HOST_SCRIPT, this.sock], { detached: true, stdio: ['ignore', out, out], cwd: path.dirname(HOST_SCRIPT) });
    child.unref();
  }

  /** A connection to the host, retrying for up to `waitMs`; null if there's none. */
  private async dial(waitMs = 0): Promise<net.Socket | null> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const c = await new Promise<net.Socket | null>((resolve) => {
        const s = net.connect(this.sock);
        s.once('connect', () => resolve(s));
        s.once('error', () => resolve(null));
      });
      if (c || Date.now() >= deadline) return c;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /** Until the host's socket stops answering (it's quitting). */
  private async gone(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const c = await this.dial();
      if (!c) return;
      c.destroy();
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  private greet(conn: net.Socket): Promise<Extract<FromHost, { ev: 'hello' }>> {
    this.conn = conn;
    conn.on('data', lines<FromHost>((m) => this.receive(m)));
    conn.on('error', () => undefined);
    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.conn = null;
      if (this.closing) return;
      // The host went away (it shouldn't): its terminals went with it.
      for (const id of [...this.running.keys()]) this.receive({ ev: 'exit', id, code: -1 });
    });
    return this.ask({ op: 'hello', req: 0 }) as Promise<Extract<FromHost, { ev: 'hello' }>>;
  }

  private receive(m: FromHost): void {
    if (m.ev === 'data') {
      for (const l of this.listeners.get(m.id) ?? []) l({ type: 'data', data: m.data });
    } else if (m.ev === 'exit') {
      for (const l of this.listeners.get(m.id) ?? []) l({ type: 'exit', code: m.code });
      this.listeners.delete(m.id);
      this.reportExit(m.id, m.code);
    } else {
      this.waiting.get(m.req)?.(m);
      this.waiting.delete(m.req);
    }
  }

  private reportExit(id: string, code: number): void {
    this.running.delete(id);
    if (this.pendingExits === null) this.exited(id, code);
    else this.pendingExits.push({ id, code });
  }

  private write1(conn: net.Socket, m: ToHost): void {
    if (!conn.destroyed) conn.write(`${JSON.stringify(m)}\n`);
  }

  private send(m: ToHost): void {
    if (this.conn) this.write1(this.conn, m);
  }

  /** Sends a request; `now` runs as the answer arrives, before any message after it is handled. */
  private ask(m: Extract<ToHost, { req: number }>, now?: (m: FromHost) => void): Promise<FromHost> {
    const req = this.nextReq++;
    return new Promise((resolve, reject) => {
      if (!this.conn) return reject(new Error('Not connected to the terminal host.'));
      this.waiting.set(req, (answer) => {
        now?.(answer);
        resolve(answer);
      });
      this.send({ ...m, req } as ToHost);
    });
  }

  onExit(handler: (id: string, code: number) => void): void {
    this.exited = handler;
    const pending = this.pendingExits ?? [];
    this.pendingExits = null;
    for (const e of pending) handler(e.id, e.code);
  }

  has(id: string): boolean {
    return this.running.has(id);
  }

  count(): number {
    return this.running.size;
  }

  spawn(id: string, opts: SpawnOptions, meta: TermMeta): void {
    if (this.running.has(id)) throw new Error('That terminal is already running.');
    if (!this.conn) throw new Error('Not connected to the terminal host.');
    this.running.set(id, meta);
    this.send({ op: 'spawn', id, opts, meta });
  }

  async attach(id: string, listener: Listener): Promise<{ snapshot: string; detach: () => void } | null> {
    if (!this.running.has(id)) return null;
    // Listen first, so nothing printed between the snapshot and now is lost.
    const set = this.listeners.get(id) ?? new Set<Listener>();
    this.listeners.set(id, set);
    // Output that arrives before the snapshot's answer is already in the snapshot (the host keeps order),
    // so it's skipped; from the answer on, it's passed along.
    let ready = false;
    const l: Listener = (e) => {
      if (ready || e.type === 'exit') listener(e);
    };
    set.add(l);
    const answer = await this.ask({ op: 'snapshot', req: 0, id }, () => (ready = true));
    const snapshot = answer.ev === 'snapshot' ? answer.data : null;
    if (snapshot === null) {
      set.delete(l);
      return null;
    }
    return { snapshot, detach: () => set.delete(l) };
  }

  write(id: string, data: string): void {
    if (this.running.has(id)) this.send({ op: 'write', id, data });
  }

  resize(id: string, cols: number, rows: number): void {
    if (this.running.has(id)) this.send({ op: 'resize', id, cols, rows });
  }

  hangup(id: string, signal: 'SIGHUP' | 'SIGTERM' = 'SIGHUP'): void {
    if (this.running.has(id)) this.send({ op: 'signal', id, signal });
  }

  live(): { id: string; meta: TermMeta }[] {
    return [...this.running].map(([id, meta]) => ({ id, meta }));
  }

  /** The server is stopping: let go of the host; its terminals keep running. */
  async shutdown(): Promise<void> {
    this.closing = true;
    this.conn?.end();
    this.conn = null;
  }

  /** Asks the host to quit, which it does only with no terminals running; then lets go of it. */
  async stopHost(): Promise<void> {
    this.send({ op: 'quit' });
    await this.shutdown();
    await this.gone();
  }

  async closeAll(graceMs = 3000): Promise<void> {
    const ids = [...this.running.keys()];
    for (const id of ids) this.hangup(id);
    const deadline = Date.now() + graceMs;
    while (this.running.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    for (const id of this.running.keys()) this.send({ op: 'signal', id, signal: 'SIGKILL' });
  }
}
