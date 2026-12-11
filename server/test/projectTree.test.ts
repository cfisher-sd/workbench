import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db.ts';
import { ItemStore } from '../src/items.ts';

let dir: string;
let root: string;
let db: Db;
const load = () => ItemStore.load(db, root, () => {});

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-tree-'));
  root = path.join(dir, 'Workbench');
  db = Db.open(path.join(dir, 'data'));
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

const read = (...p: string[]) => readFileSync(path.join(root, ...p), 'utf8');

describe('projects folder', () => {
  it('keeps projects, initiatives and threads as folders, and tasks in the database', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'Snap' });
    const init = await store.add({ kind: 'initiative', title: 'Draft swap', parentId: proj.id });
    const thread = await store.add({ kind: 'thread', title: 'Pick UI', parentId: init.id, links: [{ type: 'jira', key: 'SNAP-9' }] });
    const task = await store.add({ kind: 'task', title: 'Ask design', parentId: thread.id });
    expect(thread.path).toBe(path.join('Snap', 'Draft-swap', 'Pick-UI'));
    expect(read('Snap', 'Draft-swap', 'Pick-UI', 'thread.md')).toContain('jira: SNAP-9');
    expect(db.all('SELECT id FROM items')).toHaveLength(1);

    const again = await load();
    expect(again.list().map((i) => [i.kind, i.title, i.parentId])).toEqual([
      ['project', 'Snap', null],
      ['initiative', 'Draft swap', proj.id],
      ['thread', 'Pick UI', init.id],
      ['task', 'Ask design', thread.id],
    ]);
    expect(again.get(thread.id).links).toEqual(store.get(thread.id).links);
    expect(again.get(thread.id).history).toEqual(store.get(thread.id).history);
    expect(again.get(task.id).parentId).toBe(thread.id);
  });

  it('refuses what can’t go where', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    await expect(store.add({ kind: 'thread', title: 'E' })).rejects.toThrow('can’t be at the top level');
    await expect(store.add({ kind: 'task', title: 'T', parentId: proj.id })).rejects.toThrow('A project can’t hold a task');
    await expect(store.update(proj.id, { importance: 3 })).rejects.toThrow('no importance');
    await expect(store.update(proj.id, { due: '2026-12-20' })).rejects.toThrow('Only a tracked task has a due date');
  });

  it('renames and moves folders with what’s in them, and trashes deleted ones', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    const a = await store.add({ kind: 'initiative', title: 'A', parentId: proj.id });
    const b = await store.add({ kind: 'initiative', title: 'B', parentId: proj.id });
    const e = await store.add({ kind: 'thread', title: 'E', parentId: a.id });
    writeFileSync(path.join(root, 'P', 'A', 'E', 'plan.md'), '# Plan');

    await store.update(a.id, { title: 'Alpha' });
    expect(existsSync(path.join(root, 'P', 'Alpha', 'E', 'plan.md'))).toBe(true);
    expect(store.get(e.id).path).toBe(path.join('P', 'Alpha', 'E'));

    await store.update(e.id, { parentId: b.id });
    expect(existsSync(path.join(root, 'P', 'B', 'E', 'plan.md'))).toBe(true);
    expect(existsSync(path.join(root, 'P', 'Alpha', 'E'))).toBe(false);

    // Same name as a sibling: the folder gets a number.
    const e2 = await store.add({ kind: 'thread', title: 'E', parentId: b.id });
    expect(e2.path).toBe(path.join('P', 'B', 'E-2'));

    await store.remove(e.id);
    expect(existsSync(path.join(root, 'P', 'B', 'E'))).toBe(false);
    const trashed = readdirSync(path.join(root, '.trash'));
    expect(trashed).toHaveLength(1);
    expect(existsSync(path.join(root, '.trash', trashed[0]!, 'plan.md'))).toBe(true);
  });

  it('names folders without spaces, and renames an old one that has them', async () => {
    mkdirSync(path.join(root, 'P', 'Home cooking'), { recursive: true });
    writeFileSync(path.join(root, 'P', 'project.md'), '---\nid: p1\ntitle: P\nstatus: open\n---\n');
    writeFileSync(path.join(root, 'P', 'Home cooking', 'initiative.md'), '---\nid: i1\ntitle: Home cooking\nstatus: open\n---\n');
    const store = await load();
    const t = await store.add({ kind: 'thread', title: 'Equipping a small kitchen', parentId: 'i1' });
    expect(t.path).toBe(path.join('P', 'Home-cooking', 'Equipping-a-small-kitchen'));
    expect(store.get('i1').title).toBe('Home cooking');
    expect(existsSync(path.join(root, 'P', 'Home cooking'))).toBe(false);
  });

  it('picks up changes made outside: new folders, edited files, new files', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    const init = await store.add({ kind: 'initiative', title: 'I', parentId: proj.id });
    const thread = await store.add({ kind: 'thread', title: 'E', parentId: init.id });
    expect(store.reload()).toBe(false);
    expect(store.get(thread.id).files).toEqual([]);

    // A bare folder at the top is a project; one inside an initiative a thread.
    mkdirSync(path.join(root, 'From Finder'));
    mkdirSync(path.join(root, 'P', 'I', 'New idea'));
    writeFileSync(path.join(root, 'P', 'I', 'E', 'notes.md'), 'thinking');
    const file = path.join(root, 'P', 'I', 'initiative.md');
    writeFileSync(file, read('P', 'I', 'initiative.md').replace('title: I', 'title: Renamed by hand'));
    expect(store.reload()).toBe(true);

    const list = store.list();
    expect(list.find((i) => i.title === 'From Finder')?.kind).toBe('project');
    expect(existsSync(path.join(root, 'From Finder', 'project.md'))).toBe(true);
    expect(list.find((i) => i.title === 'New idea')).toMatchObject({ kind: 'thread', parentId: init.id });
    expect(store.get(init.id).title).toBe('Renamed by hand');
    expect(store.get(thread.id).files).toEqual(['notes.md']);
    // Ids written into new files stick.
    expect(store.reload()).toBe(false);
  });

  it('lists a thread’s artifacts/ records as its artifacts, not its files', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    const init = await store.add({ kind: 'initiative', title: 'I', parentId: proj.id });
    const thread = await store.add({ kind: 'thread', title: 'E', parentId: init.id });
    mkdirSync(path.join(root, 'P', 'I', 'E', 'artifacts'));
    writeFileSync(path.join(root, 'P', 'I', 'E', 'artifacts', 'veg.md'), '---\ntitle: Veg\nurl: https://claude.ai/artifact/x\n---\nSix of them.');
    writeFileSync(path.join(root, 'P', 'I', 'E', 'notes.md'), 'thinking');
    mkdirSync(path.join(root, 'P', 'I', 'artifacts'));
    writeFileSync(path.join(root, 'P', 'I', 'artifacts', 'plan.md'), '---\ntitle: Plan\nurl: https://docs.google.com/x\n---\n');
    store.reload();
    expect(store.get(thread.id).files).toEqual(['notes.md']);
    expect(store.get(thread.id).artifacts).toMatchObject([{ file: 'artifacts/veg.md', title: 'Veg', url: 'https://claude.ai/artifact/x', about: 'Six of them.' }]);
    expect(store.get(init.id).artifacts.map((a) => a.title)).toEqual(['Plan']);
    // Not a thread: the initiative's artifacts/ isn't taken for a thread folder.
    expect(store.list().some((i) => i.title === 'artifacts')).toBe(false);
  });

  it('makes a web link on a thread one of its artifacts, removes one to the trash, and names files by their heading', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    const init = await store.add({ kind: 'initiative', title: 'I', parentId: proj.id });
    const thread = await store.add({ kind: 'thread', title: 'E', parentId: init.id });
    await store.addLink(thread.id, { type: 'url', url: 'https://docs.google.com/d/1', label: 'Budget sheet' });
    await store.addLink(thread.id, { type: 'url', url: 'https://example.com/x' });
    const got = store.get(thread.id);
    expect(got.links.filter((l) => l.type === 'url')).toEqual([]);
    expect(got.artifacts.map((a) => [a.file, a.title, a.url])).toEqual([
      ['artifacts/Budget-sheet.md', 'Budget sheet', 'https://docs.google.com/d/1'],
      ['artifacts/example.com.md', 'example.com', 'https://example.com/x'],
    ]);
    expect(got.artifacts[0]!.at).toMatch(/^\d{4}-/);
    await expect(store.addLink(thread.id, { type: 'url', url: 'https://example.com/x', label: 'Again' })).rejects.toThrow('Already there');
    // A project still keeps web links as links.
    await store.addLink(proj.id, { type: 'url', url: 'https://example.com/p' });
    expect(store.get(proj.id).links).toHaveLength(1);

    store.removeArtifact(thread.id, 'artifacts/example.com.md');
    expect(store.get(thread.id).artifacts.map((a) => a.title)).toEqual(['Budget sheet']);
    expect(readdirSync(path.join(root, '.trash')).some((n) => n.endsWith('-example.com.md'))).toBe(true);
    expect(() => store.removeArtifact(thread.id, '../thread.md')).toThrow('No such artifact');

    writeFileSync(path.join(root, 'P', 'I', 'E', 'plan.md'), 'Intro\n\n# The plan\n');
    writeFileSync(path.join(root, 'P', 'I', 'E', 'data.csv'), 'a,b');
    store.reload();
    expect(store.get(thread.id).fileInfo['plan.md']).toMatchObject({ title: 'The plan' });
    expect(store.get(thread.id).fileInfo['data.csv']).toMatchObject({ title: null });
  });

  it('reads a folder’s old entry.md as its thread.md', async () => {
    mkdirSync(path.join(root, 'P', 'I', 'E'), { recursive: true });
    writeFileSync(path.join(root, 'P', 'I', 'E', 'entry.md'), '---\nid: old-1\ntitle: Old entry\nstatus: open\n---\nNotes');
    const store = await load();
    expect(store.get('old-1')).toMatchObject({ kind: 'thread', title: 'Old entry', notes: 'Notes' });
    expect(existsSync(path.join(root, 'P', 'I', 'E', 'thread.md'))).toBe(true);
    expect(existsSync(path.join(root, 'P', 'I', 'E', 'entry.md'))).toBe(false);
  });

  it('keeps threads in the order you put them, and moves a folder placed beside one elsewhere', async () => {
    const store = await load();
    const a = await store.add({ kind: 'initiative', title: 'A' });
    const b = await store.add({ kind: 'initiative', title: 'B' });
    const [x, y, z] = [await store.add({ kind: 'thread', title: 'x', parentId: a.id }), await store.add({ kind: 'thread', title: 'y', parentId: a.id }), await store.add({ kind: 'thread', title: 'z', parentId: a.id })];
    const w = await store.add({ kind: 'thread', title: 'w', parentId: b.id });
    await store.place(z.id, x.id, false);
    await store.place(w.id, y.id, true);
    const titles = (s: ItemStore, pid: string) => s.list().filter((i) => i.parentId === pid).map((i) => i.title);
    expect(titles(store, a.id)).toEqual(['z', 'x', 'y', 'w']);
    expect(existsSync(path.join(root, 'A', 'w', 'thread.md'))).toBe(true);
    expect(titles(await load(), a.id)).toEqual(['z', 'x', 'y', 'w']);
    await expect(store.place(x.id, a.id, true)).rejects.toThrow('beside another');
  });

  it('puts the folders back when a batch fails', async () => {
    const store = await load();
    const init = await store.add({ kind: 'initiative', title: 'I' });
    await expect(
      store.batch(async () => {
        await store.add({ kind: 'thread', title: 'Doomed', parentId: init.id });
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(existsSync(path.join(root, 'I', 'Doomed'))).toBe(false);
    expect(store.list()).toHaveLength(1);
  });
});
