// What the Workbench server and its terminal host say to each other over a Unix socket: one JSON object
// per line. Requests that want an answer carry `req`, echoed in the answer.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { SpawnOptions, TermMeta } from './term.ts';

export type ToHost =
  | { op: 'hello'; req: number }
  | { op: 'spawn'; id: string; opts: SpawnOptions; meta: TermMeta }
  | { op: 'snapshot'; req: number; id: string }
  | { op: 'write'; id: string; data: string }
  | { op: 'resize'; id: string; cols: number; rows: number }
  | { op: 'signal'; id: string; signal: 'SIGHUP' | 'SIGTERM' | 'SIGKILL' }
  | { op: 'quit' };

export type FromHost =
  | { ev: 'hello'; req: number; code: string; terms: { id: string; meta: TermMeta }[]; exited: { id: string; code: number }[] }
  | { ev: 'snapshot'; req: number; data: string | null }
  | { ev: 'data'; id: string; data: string }
  | { ev: 'exit'; id: string; code: number };

/**
 * Which build of the host this is: a hash of its code. A host left running from older code is replaced
 * when it has no terminals; while it has some it's kept, since replacing it would end them.
 */
export function hostCode(): string {
  const h = createHash('sha1');
  for (const f of ['ptyHost.ts', 'ptyProtocol.ts', 'term.ts']) h.update(readFileSync(new URL(f, import.meta.url)));
  return h.digest('hex').slice(0, 12);
}

/** Splits a stream into lines and parses each as JSON; a bad line is skipped. */
export function lines<T>(onMessage: (m: T) => void): (chunk: Buffer) => void {
  let buf = '';
  return (chunk) => {
    buf += chunk.toString('utf8');
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line) as T);
      } catch {
        // Not ours.
      }
    }
  };
}
