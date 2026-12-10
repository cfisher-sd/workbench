import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { BackupService } from '../src/backup.ts';
import { Db, SCHEMA_VERSION, syncRows } from '../src/db.ts';
import { ItemStore } from '../src/items.ts';
import { MemorySecrets } from '../src/secrets.ts';

let dir: string;
let db: Db;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-db-'));
  db = Db.open(dir);
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Db', () => {
  it('creates the schema once and reopens without migrating again', () => {
    expect(db.version()).toBe(SCHEMA_VERSION);
    db.setDoc('x', { a: 1 });
    db.close();
    db = Db.open(dir);
    expect(db.version()).toBe(SCHEMA_VERSION);
    expect(db.getDoc('x')).toEqual({ a: 1 });
    expect(db.getDoc('missing')).toBeUndefined();
  });

  it('refuses a database from a newer Workbench', () => {
    db.close();
    const raw = new DatabaseSync(path.join(dir, 'workbench.db'));
    raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    raw.close();
    expect(() => Db.open(dir)).toThrow(/newer than this Workbench/);
    db = Db.open(path.join(dir, 'other'));
  });

  it('rolls a transaction back whole, including nested ones', () => {
    expect(() =>
      db.tx(() => {
        db.setDoc('a', 1);
        db.tx(() => db.setDoc('b', 2));
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.getDoc('a')).toBeUndefined();
    expect(db.getDoc('b')).toBeUndefined();
  });

  it('writes only what changed between two lists', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const c = { id: 'c' };
    const ops: string[] = [];
    syncRows([a, b, c], [b, { id: 'a' }, { id: 'd' }], {
      insert: (i, p) => ops.push(`insert ${i.id}@${p}`),
      update: (i, _b, p) => ops.push(`update ${i.id}@${p}`),
      position: (id, p) => ops.push(`move ${id}@${p}`),
      remove: (id) => ops.push(`remove ${id}`),
    });
    expect(ops).toEqual(['move b@0', 'update a@1', 'insert d@2', 'remove c']);
  });
});

describe('ItemStore on SQLite', () => {
  it('keeps order, links and flags across a reload, and undoes a failed batch', async () => {
    const store = await ItemStore.load(db, path.join(dir, 'projects'), () => {});
    const init = await store.add({ kind: 'initiative', title: 'Shop' });
    const task = await store.add({ kind: 'task', title: 'Prices', parentId: init.id, links: [{ type: 'jira', key: 'SNAP-1' }, { type: 'url', url: 'https://example.com', label: 'Spec' }] });
    await store.add({ kind: 'task', title: 'Loose' });
    await store.move(task.id, 1);

    await expect(
      store.batch(async () => {
        await store.add({ kind: 'task', title: 'Doomed' });
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(store.list().map((i) => i.title)).toEqual(['Shop', 'Prices', 'Loose']);

    await store.remove(init.id);
    const again = await ItemStore.load(db, path.join(dir, 'projects'), () => {});
    expect(again.list()).toEqual(store.list());
    expect(again.list()[0]).toMatchObject({ title: 'Prices', parentId: null, links: [{ type: 'jira', key: 'SNAP-1' }, { type: 'url', label: 'Spec' }] });
  });
});

describe('BackupService', () => {
  it('makes one daily copy, any number on request, and keeps the newest few', async () => {
    let now = new Date(2026, 11, 9, 9, 0, 0);
    const b = new BackupService({ db, dataDir: dir, keep: 3, now: () => now });
    db.setDoc('marker', 'v1');
    expect(b.daily()?.name).toBe('workbench-2026-12-09.db');
    expect(b.daily()).toBeNull();
    for (let s = 1; s <= 3; s++) {
      now = new Date(2026, 11, 9, 9, 0, s);
      b.backUp();
    }
    const names = await readdir(b.dir);
    expect(names.sort()).toEqual(['workbench-2026-12-09-090001.db', 'workbench-2026-12-09-090002.db', 'workbench-2026-12-09-090003.db']);
    const copy = new DatabaseSync(path.join(b.dir, names[0]!), { readOnly: true });
    expect(copy.prepare("SELECT value FROM docs WHERE key = 'marker'").get()).toEqual({ value: '"v1"' });
    copy.close();
  });

  it('is offered through the API', async () => {
    const built = await buildApp({ port: 4999, dataDir: path.join(dir, 'app'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false });
    const headers = { host: 'localhost:4999', origin: 'http://localhost:4999' };
    const info = (await built.app.inject({ method: 'POST', url: '/api/data/backup', headers })).json();
    expect(info).toMatchObject({ schema: SCHEMA_VERSION, backups: [{ name: expect.stringMatching(/^workbench-.*\.db$/) }] });
    expect(info.size).toBeGreaterThan(0);
    await built.app.close();
  });
});
