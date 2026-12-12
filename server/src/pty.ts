// Terminals in the Workbench server's own process: they end when it does. Tests use these; a running
// Workbench uses the terminal host (ptyClient.ts), so its agents survive the server restarting.

import { Term, type Listener, type SpawnOptions, type TermMeta, type Terminals } from './term.ts';

export class LocalTerminals implements Terminals {
  private readonly terms = new Map<string, { term: Term; meta: TermMeta; listeners: Set<Listener> }>();
  private exited: (id: string, code: number) => void = () => undefined;

  has(id: string): boolean {
    return this.terms.has(id);
  }

  count(): number {
    return this.terms.size;
  }

  onExit(handler: (id: string, code: number) => void): void {
    this.exited = handler;
  }

  spawn(id: string, opts: SpawnOptions, meta: TermMeta): void {
    if (this.terms.has(id)) throw new Error('That terminal is already running.');
    const listeners = new Set<Listener>();
    const term = new Term(
      opts,
      (data) => {
        for (const l of listeners) l({ type: 'data', data });
      },
      (code) => {
        for (const l of listeners) l({ type: 'exit', code });
        listeners.clear();
        this.terms.delete(id);
        this.exited(id, code);
      },
    );
    this.terms.set(id, { term, meta, listeners });
  }

  async attach(id: string, listener: Listener): Promise<{ snapshot: string; detach: () => void } | null> {
    const t = this.terms.get(id);
    if (!t) return null;
    t.listeners.add(listener);
    return { snapshot: t.term.snapshot(), detach: () => t.listeners.delete(listener) };
  }

  write(id: string, data: string): void {
    this.terms.get(id)?.term.proc.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.terms.get(id)?.term.resize(cols, rows);
  }

  hangup(id: string, signal: 'SIGHUP' | 'SIGTERM' = 'SIGHUP'): void {
    this.terms.get(id)?.term.proc.kill(signal);
  }

  live(): { id: string; meta: TermMeta }[] {
    return [...this.terms].map(([id, t]) => ({ id, meta: t.meta }));
  }

  async shutdown(): Promise<void> {
    await this.closeAll();
  }

  async closeAll(graceMs = 3000): Promise<void> {
    if (this.terms.size === 0) return;
    for (const id of this.terms.keys()) this.hangup(id);
    const deadline = Date.now() + graceMs;
    while (this.terms.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    for (const t of this.terms.values()) t.term.proc.kill('SIGKILL');
  }
}
