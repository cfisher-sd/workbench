// Files dropped or pasted onto an agent's terminal. A browser never tells the page where a file lives, so
// the page sends its name and bytes; if it's exactly a file already in the session's worktree (same name
// and contents, tracked by git), that file's path is the answer, else a copy saved under the data folder
// (kept a week). The page then types the path at Claude's prompt.

import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Git } from './git.ts';

export const DROP_LIMIT = 50 * 1024 * 1024;
const KEEP_MS = 7 * 24 * 3600 * 1000;

/** A safe file name from what the browser sent: its last part, no control characters or leading dots. */
export function cleanDropName(raw: unknown): string {
  const base = (typeof raw === 'string' ? raw : '').split(/[\\/]/).pop() ?? '';
  const name = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return name || 'file';
}

/** The one tracked file in `worktree` with this name and these bytes, if exactly one. */
async function sameInWorktree(git: Git, worktree: string, name: string, bytes: Buffer): Promise<string | null> {
  if (!existsSync(worktree)) return null;
  const listed = await git.git(worktree, ['ls-files', '-z', '--', `*${name}`], 30_000).catch(() => '');
  const hits = listed.split('\0').filter((f) => f && path.basename(f) === name);
  const same = hits.filter((f) => {
    const abs = path.join(worktree, f);
    try {
      return statSync(abs).size === bytes.length && readFileSync(abs).equals(bytes);
    } catch {
      return false;
    }
  });
  return same.length === 1 ? path.join(worktree, same[0]!) : null;
}

/** Copies older than a week go. */
function sweep(root: string, now: number): void {
  if (!existsSync(root)) return;
  for (const session of readdirSync(root)) {
    const dir = path.join(root, session);
    for (const drop of existsSync(dir) ? readdirSync(dir) : []) {
      const p = path.join(dir, drop);
      try {
        if (now - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { recursive: true, force: true });
      } catch {
        // Gone already.
      }
    }
  }
}

/** Where a dropped file is for Claude: the worktree's own file when it's clearly that, else a saved copy. */
export async function placeDrop(o: { git: Git; dataDir: string; sessionId: string; worktree: string; name: string; bytes: Buffer; now?: number }): Promise<{ path: string; copied: boolean }> {
  const name = cleanDropName(o.name);
  const own = await sameInWorktree(o.git, o.worktree, name, o.bytes);
  if (own) return { path: own, copied: false };
  const root = path.join(o.dataDir, 'drops');
  const now = o.now ?? Date.now();
  sweep(root, now);
  const dir = path.join(root, o.sessionId.replace(/[^a-zA-Z0-9-]/g, ''), `${now}-${randomBytes(3).toString('hex')}`);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, o.bytes, { mode: 0o600 });
  return { path: file, copied: true };
}
