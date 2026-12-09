// Terminals Workbench owns: each session's Claude Code runs in a pseudo-terminal here, not in a window
// of its own. A headless xterm keeps a copy of the screen and scrollback, so a page that (re)connects
// gets the screen as it is, then the live output. Closing the browser tab leaves the terminal running.

import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import serialize from '@xterm/addon-serialize';
import headless from '@xterm/headless';
import pty, { type IPty } from 'node-pty';

const SCROLLBACK = 10_000;

/**
 * node-pty's prebuilt spawn-helper must be executable. Its install script sets that, but npm may not
 * run install scripts, so Workbench checks before the first terminal.
 */
function ensureSpawnHelper(): void {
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

type Listener = (event: { type: 'data'; data: string } | { type: 'exit'; code: number }) => void;

class Term {
  readonly proc: IPty;
  readonly screen: InstanceType<typeof headless.Terminal>;
  private readonly serializer = new serialize.SerializeAddon();
  readonly listeners = new Set<Listener>();

  constructor(opts: SpawnOptions, onExit: (code: number) => void) {
    const cols = opts.cols ?? 120;
    const rows = opts.rows ?? 36;
    this.screen = new headless.Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
    this.screen.loadAddon(this.serializer);
    this.proc = pty.spawn(opts.file, opts.args, { name: 'xterm-256color', cols, rows, cwd: opts.cwd, env: opts.env });
    this.proc.onData((data) => {
      this.screen.write(data);
      for (const l of this.listeners) l({ type: 'data', data });
    });
    this.proc.onExit(({ exitCode }) => {
      for (const l of this.listeners) l({ type: 'exit', code: exitCode });
      this.listeners.clear();
      this.screen.dispose();
      onExit(exitCode);
    });
  }

  snapshot(): string {
    return this.serializer.serialize({ scrollback: SCROLLBACK });
  }
}

export class TerminalHost {
  private readonly terms = new Map<string, Term>();
  private checked = false;

  has(id: string): boolean {
    return this.terms.has(id);
  }

  count(): number {
    return this.terms.size;
  }

  spawn(id: string, opts: SpawnOptions, onExit: (code: number) => void): void {
    if (this.terms.has(id)) throw new Error('That terminal is already running.');
    if (!this.checked) {
      ensureSpawnHelper();
      this.checked = true;
    }
    this.terms.set(
      id,
      new Term(opts, (code) => {
        this.terms.delete(id);
        onExit(code);
      }),
    );
  }

  /** The screen as it is now, then every change, until `detach`. */
  attach(id: string, listener: Listener): { snapshot: string; detach: () => void } | null {
    const t = this.terms.get(id);
    if (!t) return null;
    t.listeners.add(listener);
    return { snapshot: t.snapshot(), detach: () => t.listeners.delete(listener) };
  }

  write(id: string, data: string): void {
    this.terms.get(id)?.proc.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.terms.get(id);
    if (!t || !(cols >= 20 && cols <= 500 && rows >= 5 && rows <= 200)) return;
    t.proc.resize(Math.floor(cols), Math.floor(rows));
    t.screen.resize(Math.floor(cols), Math.floor(rows));
  }

  /** Hangs up, as closing a terminal window does: Claude Code saves the session and exits. */
  hangup(id: string): void {
    this.terms.get(id)?.proc.kill('SIGHUP');
  }

  /** Hangs up every terminal; anything still there after `graceMs` is killed. */
  async closeAll(graceMs = 3000): Promise<void> {
    const ids = [...this.terms.keys()];
    if (ids.length === 0) return;
    for (const id of ids) this.hangup(id);
    const deadline = Date.now() + graceMs;
    while (this.terms.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    for (const t of this.terms.values()) t.proc.kill('SIGKILL');
  }
}
