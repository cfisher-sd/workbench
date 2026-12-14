// workbench.db: one SQLite file in the data folder, through Node's built-in node:sqlite. Tables for what
// grows and gets queried (items, sessions, Jira); a `docs` table of JSON for small config. The schema is
// versioned with PRAGMA user_version: add a migration to the end of MIGRATIONS, never edit one.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

const MIGRATIONS: string[] = [
  // 1: the first schema.
  `
  CREATE TABLE docs (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE items (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('initiative', 'task')),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('open', 'done', 'dropped')),
    parent_id TEXT REFERENCES items(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
    due TEXT,
    closed_by TEXT CHECK (closed_by IN ('you', 'jira')),
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    done_at TEXT,
    title_source TEXT,
    flag_at TEXT,
    flag_text TEXT,
    history TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX items_parent ON items(parent_id);

  CREATE TABLE item_links (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('jira', 'url', 'session')),
    jira_key TEXT,
    url TEXT,
    label TEXT,
    session_id TEXT
  );
  CREATE INDEX item_links_item ON item_links(item_id);
  CREATE INDEX item_links_jira ON item_links(jira_key) WHERE jira_key IS NOT NULL;

  CREATE TABLE work_items (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    page TEXT,
    status TEXT NOT NULL CHECK (status IN ('open', 'done')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    done_at TEXT
  );

  CREATE TABLE jira_tickets (
    key TEXT PRIMARY KEY,
    data TEXT NOT NULL
  );

  CREATE TABLE jira_dismissed (
    key TEXT PRIMARY KEY,
    at TEXT NOT NULL
  );
  `,
  // 2: Agents sessions.
  `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    claude_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    repo_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    worktree TEXT NOT NULL,
    dirs TEXT NOT NULL DEFAULT '[]',
    item_id TEXT,
    work_item_id TEXT,
    ticket TEXT,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('creating', 'ready', 'failed')),
    note TEXT,
    started_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX sessions_item ON sessions(item_id);
  `,
  // 3: a session's pull request, as JSON.
  `ALTER TABLE sessions ADD COLUMN pr TEXT;`,
  // 4: chats, which have a folder and no branch.
  `ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'agent' CHECK (kind IN ('agent', 'chat'));`,
  // 5: a day's Assistant thread.
  `ALTER TABLE sessions ADD COLUMN day TEXT; CREATE INDEX sessions_day ON sessions(day);`,
  // 6: how much an initiative matters (1 low, 2 medium, 3 high; null not set).
  `ALTER TABLE items ADD COLUMN importance INTEGER;`,
  // 7: an initiative pinned to the front of Initiatives (and scored higher on the day plan).
  `ALTER TABLE items ADD COLUMN pinned_first INTEGER NOT NULL DEFAULT 0;`,
  // 8: an open task's stage on its initiative's board: todo, doing or blocked.
  `ALTER TABLE items ADD COLUMN stage TEXT NOT NULL DEFAULT 'todo';`,
  // 9: projects, initiatives and entries move to folders on disk (the old initiatives are dropped); items
  // keeps tasks, whose parent may now be a folder item, so parent_id loses its foreign key. item_meta
  // keeps folder items' history and flags.
  `
  CREATE TABLE items_new (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'task'),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('open', 'done', 'dropped')),
    parent_id TEXT,
    due TEXT,
    closed_by TEXT CHECK (closed_by IN ('you', 'jira')),
    pinned INTEGER NOT NULL DEFAULT 0,
    importance INTEGER,
    pinned_first INTEGER NOT NULL DEFAULT 0,
    stage TEXT NOT NULL DEFAULT 'todo',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    done_at TEXT,
    title_source TEXT,
    flag_at TEXT,
    flag_text TEXT,
    history TEXT NOT NULL DEFAULT '[]'
  );
  INSERT INTO items_new (id, position, kind, title, notes, status, parent_id, due, closed_by, pinned, importance, pinned_first, stage, created_at, updated_at, done_at, title_source, flag_at, flag_text, history)
    SELECT id, position, kind, title, notes, status, NULL, due, closed_by, pinned, importance, pinned_first, stage, created_at, updated_at, done_at, title_source, flag_at, flag_text, history FROM items WHERE kind = 'task';
  CREATE TABLE item_links_keep AS SELECT * FROM item_links WHERE item_id IN (SELECT id FROM items_new);
  DROP TABLE item_links;
  DROP TABLE items;
  ALTER TABLE items_new RENAME TO items;
  CREATE INDEX items_parent ON items(parent_id);
  CREATE TABLE item_links (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('jira', 'url', 'session')),
    jira_key TEXT,
    url TEXT,
    label TEXT,
    session_id TEXT
  );
  INSERT INTO item_links SELECT id, item_id, position, type, jira_key, url, label, session_id FROM item_links_keep;
  DROP TABLE item_links_keep;
  CREATE INDEX item_links_item ON item_links(item_id);
  CREATE INDEX item_links_jira ON item_links(jira_key) WHERE jira_key IS NOT NULL;
  CREATE TABLE item_meta (
    id TEXT PRIMARY KEY,
    history TEXT NOT NULL DEFAULT '[]',
    flag_at TEXT,
    flag_text TEXT
  );
  `,
  // 10: no more "keep open": an item closes when all its Jira tickets are done.
  `ALTER TABLE items DROP COLUMN pinned;`,
  // 11: environments: the local server runs Workbench started in a checkout.
  `
  CREATE TABLE server_runs (
    id TEXT PRIMARY KEY,
    env_id TEXT NOT NULL,
    config TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    exit_code INTEGER
  );
  CREATE INDEX server_runs_env ON server_runs(env_id, started_at);
  `,
  // 12: what Workbench writes into work items' tickets: clarifications (a comment a turn) and PR links.
  `
  CREATE TABLE clarifications (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    ticket TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    created_at TEXT NOT NULL,
    posted_at TEXT,
    error TEXT
  );
  CREATE INDEX clarifications_ticket ON clarifications(ticket, created_at);
  CREATE INDEX clarifications_waiting ON clarifications(session_id) WHERE posted_at IS NULL;
  CREATE TABLE ticket_prs (
    ticket TEXT NOT NULL,
    url TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (ticket, url)
  );
  `,
  // 13: an agent can work directly in a checkout (cube, cube2) instead of a worktree of its own.
  `ALTER TABLE sessions ADD COLUMN in_place INTEGER NOT NULL DEFAULT 0;`,
  // 14: an agent that left a checkout (done, or parked to free it) with no worktree made yet.
  `ALTER TABLE sessions ADD COLUMN parked INTEGER NOT NULL DEFAULT 0;`,
  // 15: no more Workshop: its list and sessions' links to it go (work goes through threads now).
  `
  DROP TABLE work_items;
  ALTER TABLE sessions DROP COLUMN work_item_id;
  `,
  // 16: a tracked task made as a work item, so it's one before it has a Jira ticket (a draft).
  `ALTER TABLE items ADD COLUMN work_item INTEGER NOT NULL DEFAULT 0;`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;
export const DB_FILE = 'workbench.db';

export class Db {
  readonly file: string;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;

  private constructor(file: string, db: DatabaseSync) {
    this.file = file;
    this.db = db;
  }

  /** Opens (or creates) the database in the data folder and brings its schema up to date. */
  static open(dataDir: string): Db {
    mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, DB_FILE);
    const db = new Db(file, new DatabaseSync(file));
    db.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
    db.migrate();
    return db;
  }

  version(): number {
    return Number((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  }

  private migrate(): void {
    const from = this.version();
    if (from > SCHEMA_VERSION) throw new Error(`workbench.db is schema ${from}, newer than this Workbench (${SCHEMA_VERSION}). Update Workbench.`);
    for (let v = from; v < SCHEMA_VERSION; v++) {
      this.tx(() => {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  /** A prepared statement, cached by its SQL. */
  sql(text: string): StatementSync {
    let s = this.statements.get(text);
    if (!s) {
      s = this.db.prepare(text);
      this.statements.set(text, s);
    }
    return s;
  }

  run(text: string, ...params: SQLInputValue[]): void {
    this.sql(text).run(...params);
  }

  all<T>(text: string, ...params: SQLInputValue[]): T[] {
    return this.sql(text).all(...params) as T[];
  }

  /** Runs `fn` in a transaction: all of it is written, or none. Nests (inner calls join the outer one). */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth = 0;
    }
  }

  /**
   * Like tx, for an async `fn`. Only for work that awaits nothing but these stores (which write
   * synchronously): an await on real I/O would let another request's writes join this transaction.
   */
  async txAsync<T>(fn: () => Promise<T>): Promise<T> {
    if (this.depth > 0) {
      this.depth++;
      try {
        return await fn();
      } finally {
        this.depth--;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = await fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth = 0;
    }
  }

  /** A JSON document from `docs`, or undefined. */
  getDoc(key: string): unknown {
    const row = this.sql('SELECT value FROM docs WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.value);
    } catch {
      return undefined;
    }
  }

  setDoc(key: string, value: unknown): void {
    this.run('INSERT INTO docs (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  /** A consistent copy of the whole database, safe while it's in use. `dest` must not exist. */
  copyTo(dest: string): void {
    this.db.prepare('VACUUM INTO ?').run(dest);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

/**
 * Writes the difference between two versions of an ordered list as row changes: new rows inserted,
 * changed ones (a new object) updated, moved ones repositioned, missing ones deleted. Stores keep
 * immutable lists, so an unchanged item is the same object.
 */
export function syncRows<T extends { id: string }>(
  prev: readonly T[],
  next: readonly T[],
  ops: { insert: (item: T, position: number) => void; update: (item: T, before: T, position: number) => void; position: (id: string, position: number) => void; remove: (id: string) => void },
): void {
  const before = new Map(prev.map((item, i) => [item.id, { item, i }]));
  const kept = new Set<string>();
  next.forEach((item, i) => {
    kept.add(item.id);
    const old = before.get(item.id);
    if (!old) ops.insert(item, i);
    else if (old.item !== item) ops.update(item, old.item, i);
    else if (old.i !== i) ops.position(item.id, i);
  });
  for (const id of before.keys()) if (!kept.has(id)) ops.remove(id);
}
