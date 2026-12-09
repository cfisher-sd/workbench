// Copies of workbench.db in the data folder's backups/: one a day (the first time Workbench runs that
// day, checked hourly), and one whenever you ask. The newest 14 are kept. Each is a complete SQLite file;
// to restore one, quit Workbench and copy it over workbench.db.

import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { localDay } from '../../shared/items.ts';
import type { Db } from './db.ts';

export interface BackupInfo {
  name: string;
  size: number;
  at: string;
}

const NAME = /^workbench-(\d{4}-\d{2}-\d{2})(?:-(\d{6}))?\.db$/;
const HOUR = 3_600_000;

export class BackupService {
  readonly dir: string;
  private timer: NodeJS.Timeout | null = null;
  private readonly deps: { db: Db; dataDir: string; keep?: number; now?: () => Date };

  constructor(deps: BackupService['deps']) {
    this.deps = deps;
    this.dir = path.join(deps.dataDir, 'backups');
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Newest first. */
  list(): BackupInfo[] {
    let names: string[];
    try {
      names = readdirSync(this.dir).filter((n) => NAME.test(n));
    } catch {
      return [];
    }
    return names
      .map((name) => {
        const s = statSync(path.join(this.dir, name));
        return { name, size: s.size, at: s.mtime.toISOString() };
      })
      .sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name));
  }

  /** Copies the database now. A daily copy is named by the day; one you ask for also has the time. */
  backUp(kind: 'daily' | 'manual' = 'manual'): BackupInfo {
    mkdirSync(this.dir, { recursive: true });
    const now = this.now();
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
    const name = kind === 'daily' ? `workbench-${localDay(now)}.db` : `workbench-${localDay(now)}-${time}.db`;
    const dest = path.join(this.dir, name);
    const tmp = path.join(this.dir, `.${name}.${process.pid}.tmp`);
    rmSync(tmp, { force: true });
    this.deps.db.copyTo(tmp);
    renameSync(tmp, dest);
    this.prune();
    return this.list().find((b) => b.name === name)!;
  }

  /** Makes today's copy if there isn't one yet. */
  daily(): BackupInfo | null {
    const today = localDay(this.now());
    if (this.list().some((b) => NAME.exec(b.name)?.[1] === today)) return null;
    return this.backUp('daily');
  }

  private prune(): void {
    for (const old of this.list().slice(this.deps.keep ?? 14)) rmSync(path.join(this.dir, old.name), { force: true });
  }

  start(): void {
    const run = () => {
      try {
        this.daily();
      } catch {
        // Tried again in an hour.
      }
    };
    run();
    this.timer = setInterval(run, HOUR);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
