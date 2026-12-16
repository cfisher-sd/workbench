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
    expect(read('Snap', 'Draft-swap', 'Pick-UI', 'about.md')).toContain('jira: SNAP-9');
    // Each folder item's file is about.md, whatever it is: nothing records its kind.
    expect(read('Snap', 'Draft-swap', 'about.md')).not.toMatch(/kind|initiative/);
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

  it('refuses what can’t go where, and settles a folder’s kind from where it goes', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    // Asked for at the top, a folder is a project; inside something, a thread.
    expect((await store.add({ kind: 'thread', title: 'E' })).kind).toBe('project');
    expect((await store.add({ kind: 'initiative', title: 'I', parentId: proj.id })).kind).toBe('thread');
    const task = await store.add({ kind: 'task', title: 'T', parentId: proj.id });
    await expect(store.add({ kind: 'task', title: 'U', parentId: task.id })).rejects.toThrow('A task can’t hold a task');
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
    writeFileSync(path.join(root, 'P', 'about.md'), '---\nid: p1\ntitle: P\nstatus: open\n---\n');
    writeFileSync(path.join(root, 'P', 'Home cooking', 'about.md'), '---\nid: i1\ntitle: Home cooking\nstatus: open\n---\n');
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

    // A folder with an about.md is an item (a thread here); a bare one isn't, wherever it is.
    mkdirSync(path.join(root, 'From Finder'));
    mkdirSync(path.join(root, 'P', 'I', 'New idea'));
    writeFileSync(path.join(root, 'P', 'I', 'New idea', 'about.md'), '---\ntitle: New idea\n---\n');
    mkdirSync(path.join(root, 'P', 'I', 'E', 'research'));
    writeFileSync(path.join(root, 'P', 'I', 'E', 'notes.md'), 'thinking');
    const file = path.join(root, 'P', 'I', 'about.md');
    writeFileSync(file, read('P', 'I', 'about.md').replace('title: I', 'title: Renamed by hand'));
    expect(store.reload()).toBe(true);

    const list = store.list();
    expect(list.some((i) => i.title === 'From Finder' || i.title === 'research')).toBe(false);
    expect(existsSync(path.join(root, 'From Finder', 'about.md'))).toBe(false);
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
    // A project's web links are its artifacts too, in its own folder.
    await store.addLink(proj.id, { type: 'url', url: 'https://example.com/p', label: 'Layout map' });
    expect(store.get(proj.id).links).toEqual([]);
    expect(store.get(proj.id).artifacts.map((a) => [a.file, a.title])).toEqual([['artifacts/Layout-map.md', 'Layout map']]);
    store.recordArtifact(proj.id, { title: 'Published page', url: 'https://claude.ai/artifact/p1' });
    expect(store.get(proj.id).artifacts.map((a) => a.title)).toContain('Published page');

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

  it('reads the old per-kind files (and entry.md) as about.md, and works kinds out from the folders', async () => {
    mkdirSync(path.join(root, 'P', 'I', 'E'), { recursive: true });
    writeFileSync(path.join(root, 'P', 'project.md'), '---\nid: p-1\ntitle: P\nstatus: open\n---\n');
    writeFileSync(path.join(root, 'P', 'I', 'initiative.md'), '---\nid: i-1\ntitle: I\nstatus: open\n---\n');
    writeFileSync(path.join(root, 'P', 'I', 'E', 'entry.md'), '---\nid: old-1\ntitle: Old entry\nstatus: open\n---\nNotes');
    const store = await load();
    expect(store.get('old-1')).toMatchObject({ kind: 'thread', title: 'Old entry', notes: 'Notes' });
    expect(store.get('i-1').kind).toBe('initiative');
    expect(store.get('p-1').kind).toBe('project');
    for (const dir of [['P'], ['P', 'I'], ['P', 'I', 'E']]) expect(existsSync(path.join(root, ...dir, 'about.md'))).toBe(true);
    expect(existsSync(path.join(root, 'P', 'I', 'E', 'entry.md'))).toBe(false);
    expect(existsSync(path.join(root, 'P', 'project.md'))).toBe(false);
  });

  it('makes a thread an initiative once something is put in it, and a thread again once that’s gone', async () => {
    const store = await load();
    const proj = await store.add({ kind: 'project', title: 'P' });
    const t = await store.add({ kind: 'thread', title: 'T', parentId: proj.id });
    const u = await store.add({ kind: 'thread', title: 'U', parentId: proj.id });
    writeFileSync(path.join(root, 'P', 'T', 'notes.md'), 'kept');
    store.reload();
    const inner = await store.add({ kind: 'thread', title: 'Inner', parentId: t.id });
    expect(store.get(t.id).kind).toBe('initiative');
    // Its own notes stay its files; what's inside isn't one of them.
    expect(store.get(t.id).files).toEqual(['notes.md']);
    await store.update(u.id, { parentId: t.id });
    await store.update(inner.id, { parentId: proj.id });
    await store.update(u.id, { parentId: proj.id });
    expect(store.get(t.id).kind).toBe('thread');
    expect(readdirSync(path.join(root, 'P', 'T')).sort()).toEqual(['about.md', 'notes.md']);
    expect((await load()).get(t.id).kind).toBe('thread');
  });

  it('opens a thread’s exploration, then its work, and keeps that in its file', async () => {
    const store = await load();
    const p = await store.add({ kind: 'project', title: 'P' });
    const t = await store.add({ kind: 'thread', title: 'T', parentId: p.id });
    await expect(store.update(p.id, { reached: 'exploration' })).rejects.toThrow('Only a thread or initiative');
    await store.update(t.id, { notes: 'Just the idea' });
    expect(store.get(t.id)!.reached).toBeNull();
    await store.update(t.id, { reached: 'exploration' });
    expect(read('P', 'T', 'about.md')).toContain('stage: exploration');
    await store.update(t.id, { reached: 'execution' });
    expect((await load()).get(t.id)!.reached).toBe('execution');
  });

  it('opens a thread’s work straight from concept, without exploring it first', async () => {
    const store = await load();
    const p = await store.add({ kind: 'project', title: 'P' });
    const t = await store.add({ kind: 'thread', title: 'T', parentId: p.id });
    await store.update(t.id, { reached: 'execution' });
    expect(read('P', 'T', 'about.md')).toContain('stage: execution');
    expect((await load()).get(t.id)!.reached).toBe('execution');
  });

  it('keeps threads in the order you put them, and moves a folder placed beside one elsewhere', async () => {
    const store = await load();
    const a = await store.add({ kind: 'project', title: 'A' });
    const b = await store.add({ kind: 'project', title: 'B' });
    const [x, y, z] = [await store.add({ kind: 'thread', title: 'x', parentId: a.id }), await store.add({ kind: 'thread', title: 'y', parentId: a.id }), await store.add({ kind: 'thread', title: 'z', parentId: a.id })];
    const w = await store.add({ kind: 'thread', title: 'w', parentId: b.id });
    await store.place(z.id, x.id, false);
    await store.place(w.id, y.id, true);
    const titles = (s: ItemStore, pid: string) => s.list().filter((i) => i.parentId === pid).map((i) => i.title);
    expect(titles(store, a.id)).toEqual(['z', 'x', 'y', 'w']);
    expect(existsSync(path.join(root, 'A', 'w', 'about.md'))).toBe(true);
    expect(titles(await load(), a.id)).toEqual(['z', 'x', 'y', 'w']);
    await expect(store.place(x.id, a.id, true)).rejects.toThrow('beside an initiative or thread');
    // Anything inside a project can sit beside anything else there, a thread beside an initiative too.
    await store.add({ kind: 'thread', title: 'inner', parentId: y.id });
    await store.place(z.id, y.id, true);
    expect(titles(store, a.id)).toEqual(['x', 'y', 'z', 'w']);
    await expect(store.place(y.id, z.id, true)).resolves.toBeUndefined();
  });

  it('puts the folders back when a batch fails', async () => {
    const store = await load();
    const init = await store.add({ kind: 'project', title: 'I' });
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
