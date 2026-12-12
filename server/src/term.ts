// One terminal: a program in a pseudo-terminal, with a headless xterm keeping a copy of its screen and
// scrollback, so whoever (re)connects gets the screen as it is, then the live output. Used in the
// Workbench server (tests) and in the terminal host (server/src/ptyHost.ts), which outlives the server.

import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import serialize from '@xterm/addon-serialize';
import headless from '@xterm/headless';
import pty, { type IPty } from 'node-pty';

export const SCROLLBACK = 10_000;

/**
 * node-pty's prebuilt spawn-helper must be executable. Its install script sets that, but npm may not
 * run install scripts, so it's checked before the first terminal.
 */
let checked = false;
export function ensureSpawnHelper(): void {
  if (checked) return;
  checked = true;
  const root = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
  for (const p of [path.join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'), path.join(root, 'build', 'Release', 'spawn-helper')]) {
    if (!existsSync(p)) continue;
    try {
      accessSync(p, constants.X_OK);
    } catch {
      chmodSync(p, 0o755);
    }
  }
}

export interface SpawnOptions {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols?: number;
  rows?: number;
}

/** What the session's owner keeps with a terminal, so it can take it back after a restart: its hooks' token. */
export interface TermMeta {
  token: string;
  /** The folder it started in (none from older builds). */
  cwd?: string;
}

export type TermEvent = { type: 'data'; data: string } | { type: 'exit'; code: number };
export type Listener = (event: TermEvent) => void;

export class Term {
  readonly proc: IPty;
  readonly screen: InstanceType<typeof headless.Terminal>;
  private readonly serializer = new serialize.SerializeAddon();

  constructor(opts: SpawnOptions, onData: (data: string) => void, onExit: (code: number) => void) {
    ensureSpawnHelper();
    const cols = opts.cols ?? 120;
    const rows = opts.rows ?? 36;
    this.screen = new headless.Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
    this.screen.loadAddon(this.serializer);
    this.proc = pty.spawn(opts.file, opts.args, { name: 'xterm-256color', cols, rows, cwd: opts.cwd, env: opts.env });
    this.proc.onData((data) => {
      this.screen.write(data);
      onData(data);
    });
    this.proc.onExit(({ exitCode }) => {
      this.screen.dispose();
      onExit(exitCode);
    });
  }

  snapshot(): string {
    return this.serializer.serialize({ scrollback: SCROLLBACK });
  }

  resize(cols: number, rows: number): void {
    if (!(cols >= 20 && cols <= 500 && rows >= 5 && rows <= 200)) return;
    this.proc.resize(Math.floor(cols), Math.floor(rows));
    this.screen.resize(Math.floor(cols), Math.floor(rows));
  }
}

/** Where sessions' terminals live: in the server itself (tests), or in the terminal host that outlives it. */
export interface Terminals {
  has(id: string): boolean;
  count(): number;
  /** Starts one. A failure to start is reported as its exit. */
  spawn(id: string, opts: SpawnOptions, meta: TermMeta): void;
  /** The screen as it is now, then every change, until `detach`; null if it isn't running. */
  attach(id: string, listener: Listener): Promise<{ snapshot: string; detach: () => void } | null>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  /**
   * Hangs up, as closing a terminal window does: Claude Code saves the session and exits. `SIGTERM` for
   * one that didn't (it saves as it goes, so nothing is lost).
   */
  hangup(id: string, signal?: 'SIGHUP' | 'SIGTERM'): void;
  /** Called once with whatever handles exits: each terminal's, when it ends (also ones that ended while the server was away). */
  onExit(handler: (id: string, code: number) => void): void;
  /** The terminals running now and what was kept with them: after a restart, the ones to take back. */
  live(): { id: string; meta: TermMeta }[];
  /** The server is stopping. In-process terminals end; the terminal host's keep running. */
  shutdown(): Promise<void>;
  /** Hangs up every terminal; anything still there after `graceMs` is killed. */
  closeAll(graceMs?: number): Promise<void>;
}
