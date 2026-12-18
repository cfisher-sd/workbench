import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { tasksGreen } from '../src/items.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let built: App;
const make = () => buildApp({ port: PORT, dataDir: dir, secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false });
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-items2-'));
  built = await make();
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('items API', () => {
  it('keeps a project’s setup in its about.md, and refuses one on anything else', async () => {
    const wb = (await call('POST', '/api/items', { kind: 'project', title: 'Workbench' })).json();
    expect(wb.setup).toEqual({ tickets: 'jira' });
    const set = (await call('PUT', `/api/items/${wb.id}`, { setup: { tickets: 'none' } })).json();
    expect(set.setup).toEqual({ tickets: 'none' });
    const root = (await call('GET', '/api/health')).json().projectsDir as string;
    expect(readFileSync(path.join(root, 'Workbench', 'about.md'), 'utf8')).toMatch(/tickets: none\n/);
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Footers', parentId: wb.id })).json();
    expect((await call('PUT', `/api/items/${thread.id}`, { setup: { tickets: 'none' } })).statusCode).toBe(400);
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === wb.id).setup).toEqual({ tickets: 'none' });
  });

  it('keeps a project’s icon as an image in its folder, named in its about.md', async () => {
    const wb = (await call('POST', '/api/items', { kind: 'project', title: 'Workbench' })).json();
    const root = (await call('GET', '/api/health')).json().projectsDir as string;
    const upload = (bytes: Buffer, id = wb.id) => built.app.inject({ method: 'POST', url: `/api/items/${id}/icon`, headers: { ...headers, 'content-type': 'application/octet-stream' }, payload: bytes });
    expect((await call('GET', `/api/items/${wb.id}/icon`)).statusCode).toBe(404);

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
    const set = (await upload(png)).json();
    expect(set.setup).toEqual({ tickets: 'jira', icon: 'icon.png' });
    expect(readFileSync(path.join(root, 'Workbench', 'about.md'), 'utf8')).toMatch(/\nicon: icon.png\n/);
    const got = await call('GET', `/api/items/${wb.id}/icon`);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.rawPayload.equals(png)).toBe(true);

    // A new one replaces it; the setup's other choices are kept.
    await call('PUT', `/api/items/${wb.id}`, { setup: { ...set.setup, tickets: 'none' } });
    const svg = (await upload(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).json();
    expect(svg.setup).toEqual({ tickets: 'none', icon: 'icon.svg' });
    expect(existsSync(path.join(root, 'Workbench', 'icon.png'))).toBe(false);
    const shown = await call('GET', `/api/items/${wb.id}/icon`);
    expect(shown.headers['content-type']).toBe('image/svg+xml');
    expect(shown.headers['content-security-policy']).toMatch(/default-src 'none'/);

    // Not an image, or not a project: refused.
    expect((await upload(Buffer.from('hello'))).statusCode).toBe(400);
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Footers', parentId: wb.id })).json();
    expect((await upload(png, thread.id)).statusCode).toBe(400);
    // A name with a folder in it never reaches the file system.
    expect((await call('PUT', `/api/items/${wb.id}`, { setup: { tickets: 'none', icon: '../secret.png' } })).json().setup).toEqual({ tickets: 'none' });

    // Kept across restarts; removed, it's the box again.
    await call('PUT', `/api/items/${wb.id}`, { setup: { tickets: 'none', icon: 'icon.svg' } });
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === wb.id).setup).toEqual({ tickets: 'none', icon: 'icon.svg' });
    expect((await call('DELETE', `/api/items/${wb.id}/icon`)).json().setup).toEqual({ tickets: 'none' });
    expect(existsSync(path.join(root, 'Workbench', 'icon.svg'))).toBe(false);
    expect(readFileSync(path.join(root, 'Workbench', 'about.md'), 'utf8')).not.toMatch(/icon:/);
  });

  it('builds an initiative with tasks, links tickets, and keeps it across restarts', async () => {
    const shop = (await call('POST', '/api/items', { kind: 'project', title: 'Shop revamp' })).json();
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Fix prices', parentId: shop.id, due: '2026-12-10' })).json();
    expect(task).toMatchObject({ parentId: shop.id, due: '2026-12-10', status: 'open' });

    const linked = (await call('POST', `/api/items/${task.id}/links`, { type: 'jira', key: 'snap-1' })).json();
    expect(linked.links[0]).toMatchObject({ type: 'jira', key: 'SNAP-1' });
    await call('POST', `/api/items/${task.id}/links`, { type: 'jira', key: 'SNAP-2' });
    expect((await call('POST', `/api/items/${task.id}/links`, { type: 'jira', key: 'SNAP-1' })).statusCode).toBe(409);

    const done = (await call('PUT', `/api/items/${task.id}`, { status: 'done' })).json();
    expect(done).toMatchObject({ status: 'done', closedBy: 'you' });
    expect(done.history.map((h: { text: string }) => h.text)).toEqual(['Created', 'Linked SNAP-1', 'Linked SNAP-2', 'Marked done']);

    // The task is a row; the project is a folder.
    expect(built.db.all('SELECT id FROM items')).toHaveLength(1);
    expect(existsSync(path.join(dir, 'projects', 'Shop-revamp', 'about.md'))).toBe(true);
    expect(built.db.all<{ jira_key: string }>('SELECT jira_key FROM item_links ORDER BY position').map((l) => l.jira_key)).toEqual(['SNAP-1', 'SNAP-2']);
    await built.app.close();
    built = await make();
    const items = (await call('GET', '/api/items')).json();
    expect(items.find((i: { id: string }) => i.id === task.id).links).toHaveLength(2);
  });

  it('keeps an initiative’s importance across restarts, and refuses bad ones', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'Snap' })).json();
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Draft swap', parentId: proj.id })).json();
    await call('POST', '/api/items', { kind: 'thread', title: 'Inside', parentId: init.id });
    expect(init.importance).toBeNull();
    expect((await call('PUT', `/api/items/${proj.id}`, { importance: 2 })).statusCode).toBe(400);
    expect((await call('PUT', `/api/items/${init.id}`, { importance: 3 })).json().importance).toBe(3);
    expect((await call('PUT', `/api/items/${init.id}`, { importance: 5 })).statusCode).toBe(400);
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === init.id).importance).toBe(3);
    expect((await call('PUT', `/api/items/${init.id}`, { importance: null })).json().importance).toBeNull();
    // Pinning: folder items only, kept across restarts.
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'T' })).json();
    expect((await call('PUT', `/api/items/${task.id}`, { pinnedFirst: true })).statusCode).toBe(400);
    expect((await call('PUT', `/api/items/${init.id}`, { pinnedFirst: true })).json().pinnedFirst).toBe(true);
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === init.id).pinnedFirst).toBe(true);
  });

  it('makes a ticket linked on a thread one of its work items, once', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'P' })).json();
    const t = (await call('POST', '/api/items', { kind: 'thread', title: 'T', parentId: proj.id })).json();
    const back = (await call('POST', `/api/items/${t.id}/links`, { type: 'jira', key: 'SNAP-5' })).json();
    expect(back.links).toEqual([]);
    expect(back.reached).toBe('execution');
    const work = built.items.workOf(t.id);
    expect(work).toHaveLength(1);
    expect(work[0]).toMatchObject({ kind: 'task', title: 'SNAP-5', titleSource: 'SNAP-5', parentId: t.id });
    expect((await call('POST', `/api/items/${t.id}/links`, { type: 'jira', key: 'SNAP-5' })).statusCode).toBe(409);
    // A ticket on a project stays a link.
    expect((await call('POST', `/api/items/${proj.id}/links`, { type: 'jira', key: 'SNAP-6' })).json().links).toHaveLength(1);
  });

  it('defines a thread’s work: in a Jira project only with its ticket, ready to go at once', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'P' })).json();
    const t = (await call('POST', '/api/items', { kind: 'thread', title: 'T', parentId: proj.id })).json();
    const define = (body: object) => call('POST', `/api/items/${t.id}/define-work`, body);
    // No ticket, or not a ticket: refused, and nothing made.
    expect((await define({ title: 'Do it', brief: 'How' })).statusCode).toBe(400);
    expect((await define({ title: 'Do it', ticket: 'soon' })).statusCode).toBe(400);
    expect(built.items.workOf(t.id)).toHaveLength(0);
    const w = (await define({ title: '', brief: 'The brief', ticket: 'https://x.atlassian.net/browse/SNAP-7' })).json();
    expect(w).toMatchObject({ kind: 'task', title: 'SNAP-7', titleSource: 'SNAP-7', notes: 'The brief', parentId: t.id, stage: 'ready', workItem: true });
    expect(w.links).toMatchObject([{ type: 'jira', key: 'SNAP-7', url: 'https://x.atlassian.net/browse/SNAP-7' }]);
    expect(built.items.get(t.id).reached).toBe('execution');
    expect((await define({ ticket: 'snap-7' })).statusCode).toBe(409);
    // Where the project tracks its own work: a title is enough.
    await call('PUT', `/api/items/${proj.id}`, { setup: { tickets: 'none' } });
    const u = (await call('POST', '/api/items', { kind: 'thread', title: 'U', parentId: proj.id })).json();
    expect((await call('POST', `/api/items/${u.id}/define-work`, { title: ' ' })).statusCode).toBe(400);
    const own = (await call('POST', `/api/items/${u.id}/define-work`, { title: 'Footers', brief: 'Make them' })).json();
    expect(own).toMatchObject({ title: 'Footers', titleSource: null, notes: 'Make them', stage: 'ready', links: [] });
  });

  it('moves tickets linked straight on a thread to work items when it starts', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'P' })).json();
    const t = (await call('POST', '/api/items', { kind: 'thread', title: 'T', parentId: proj.id })).json();
    // As an older Workbench left it: the ticket in the thread's own file.
    const file = path.join(dir, 'projects', 'P', 'T', 'about.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('order:', 'links:\n  - jira: SNAP-9\norder:'));
    await built.app.close();
    built = await make();
    const again = built.items.get(t.id);
    expect(again.links).toEqual([]);
    expect(built.items.workOf(t.id).map((w) => w.title)).toEqual(['SNAP-9']);
    expect(readFileSync(file, 'utf8')).not.toContain('SNAP-9');
  });

  it('opens a thread’s exploration, then its work', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'P' })).json();
    const t = (await call('POST', '/api/items', { kind: 'thread', title: 'T', parentId: proj.id })).json();
    expect(t.reached).toBeNull();
    expect((await call('PUT', `/api/items/${t.id}`, { reached: 'exploration' })).json().reached).toBe('exploration');
    expect((await call('PUT', `/api/items/${t.id}`, { reached: 'execution' })).json().reached).toBe('execution');
  });

  it('opens a thread’s work without exploring it first', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'P' })).json();
    const t = (await call('POST', '/api/items', { kind: 'thread', title: 'T', parentId: proj.id })).json();
    expect((await call('PUT', `/api/items/${t.id}`, { reached: 'execution' })).json().reached).toBe('execution');
  });

  it('moves a task through the stages, and keeps its stage when it’s done and reopened', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Board' })).json();
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Card', parentId: init.id })).json();
    expect(task.stage).toBe('todo');
    expect((await call('PUT', `/api/items/${task.id}`, { stage: 'doing' })).json().stage).toBe('doing');
    expect((await call('PUT', `/api/items/${task.id}`, { stage: 'nope' })).statusCode).toBe(400);
    expect((await call('PUT', `/api/items/${init.id}`, { stage: 'doing' })).statusCode).toBe(400);
    await call('PUT', `/api/items/${task.id}`, { status: 'done' });
    const back = (await call('PUT', `/api/items/${task.id}`, { status: 'open', stage: 'blocked' })).json();
    expect(back).toMatchObject({ status: 'open', stage: 'blocked' });
    expect(back.history.map((h: { text: string }) => h.text)).toEqual(['Created', 'Moved to In progress', 'Marked done', 'Moved to Blocked', 'Reopened by you']);
    await built.app.close();
    built = await make();
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === task.id).stage).toBe('blocked');
  });

  it('only lets initiatives hold items, and refuses loops', async () => {
    const a = (await call('POST', '/api/items', { kind: 'initiative', title: 'A' })).json();
    const b = (await call('POST', '/api/items', { kind: 'initiative', title: 'B', parentId: a.id })).json();
    const t = (await call('POST', '/api/items', { kind: 'task', title: 'T' })).json();
    expect((await call('POST', '/api/items', { kind: 'task', title: 'X', parentId: t.id })).statusCode).toBe(400);
    expect((await call('PUT', `/api/items/${a.id}`, { parentId: b.id })).statusCode).toBe(400);
    expect((await call('PUT', `/api/items/${a.id}`, { kind: 'task' })).statusCode).toBe(400);
  });

  it('moves children up a level when their initiative is deleted', async () => {
    const a = (await call('POST', '/api/items', { kind: 'initiative', title: 'A' })).json();
    const b = (await call('POST', '/api/items', { kind: 'initiative', title: 'B', parentId: a.id })).json();
    const t = (await call('POST', '/api/items', { kind: 'task', title: 'T', parentId: b.id })).json();
    await call('DELETE', `/api/items/${b.id}`);
    const items = (await call('GET', '/api/items')).json();
    expect(items.find((i: { id: string }) => i.id === t.id).parentId).toBe(a.id);
  });

  it('places a thread beside another, and refuses a bad place', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'I' })).json();
    const one = (await call('POST', '/api/items', { kind: 'thread', title: 'one', parentId: init.id })).json();
    const two = (await call('POST', '/api/items', { kind: 'thread', title: 'two', parentId: init.id })).json();
    const list = (await call('POST', `/api/items/${two.id}/place`, { beside: one.id, after: false })).json();
    expect(list.filter((i: { parentId: string }) => i.parentId === init.id).map((i: { title: string }) => i.title)).toEqual(['two', 'one']);
    expect((await call('POST', `/api/items/${two.id}/place`, { beside: one.id })).statusCode).toBe(400);
    expect((await call('POST', `/api/items/${two.id}/place`, { beside: init.id, after: true })).statusCode).toBe(400);
  });

  it('keeps a thread’s simple tasks in its tasks.md, editing only their lines', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Home' })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Kitchen', parentId: init.id })).json();
    const file = path.join(dir, 'projects', 'Home', 'Kitchen', 'tasks.md');
    let item = (await call('POST', `/api/items/${thread.id}/task-list`, { op: 'add', text: 'Buy a knife' })).json();
    item = (await call('POST', `/api/items/${thread.id}/task-list`, { op: 'add', text: 'Buy a pan' })).json();
    expect(readFileSync(file, 'utf8')).toBe('- [ ] Buy a knife\n- [ ] Buy a pan\n');
    expect(item.taskList).toEqual([
      { line: 0, done: false, text: 'Buy a knife' },
      { line: 1, done: false, text: 'Buy a pan' },
    ]);
    // Its tasks.md is its list, not one of its files, and doesn't move it along.
    expect(item.files).toEqual([]);

    // Edited outside (by Claude, say): a heading goes in above; Workbench reads it again.
    writeFileSync(file, '# Shopping\n\n' + readFileSync(file, 'utf8'));
    built.items.reload();
    item = (await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === thread.id);
    expect(item.taskList.map((t: { line: number }) => t.line)).toEqual([2, 3]);
    // An edit made against the old lines is refused, not misapplied.
    expect((await call('POST', `/api/items/${thread.id}/task-list`, { op: 'tick', line: 0, expect: 'Buy a knife', done: true })).statusCode).toBe(409);
    item = (await call('POST', `/api/items/${thread.id}/task-list`, { op: 'tick', line: 2, expect: 'Buy a knife', done: true })).json();
    item = (await call('POST', `/api/items/${thread.id}/task-list`, { op: 'rename', line: 3, expect: 'Buy a pan', text: 'Buy a 10" pan' })).json();
    item = (await call('POST', `/api/items/${thread.id}/task-list`, { op: 'remove', line: 2, expect: 'Buy a knife' })).json();
    expect(readFileSync(file, 'utf8')).toBe('# Shopping\n\n- [ ] Buy a 10" pan\n');

    const task = (await call('POST', '/api/items', { kind: 'task', title: 'T' })).json();
    expect((await call('POST', `/api/items/${task.id}/task-list`, { op: 'add', text: 'x' })).statusCode).toBe(400);
    expect((await call('POST', `/api/items/${thread.id}/task-list`, { op: 'tick', line: 0 })).statusCode).toBe(400);
  });

  it('refuses bad input', async () => {
    expect((await call('POST', '/api/items', { kind: 'task', title: ' ' })).statusCode).toBe(400);
    expect((await call('POST', '/api/items', { kind: 'epic', title: 'X' })).statusCode).toBe(400);
    const t = (await call('POST', '/api/items', { kind: 'task', title: 'T' })).json();
    expect((await call('PUT', `/api/items/${t.id}`, { due: '2026-13-01' })).statusCode).toBe(400);
    expect((await call('POST', `/api/items/${t.id}/links`, { type: 'url', url: 'javascript:x' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/items/nope', { title: 'x' })).statusCode).toBe(404);
  });
});

describe('Tasks light', () => {
  it('lights for open tasks due today or overdue', () => {
    const base = { notes: '', parentId: null, links: [], closedBy: null, importance: null, pinnedFirst: false, reached: null, stage: 'todo' as const, workItem: false, path: null, files: [], taskList: [], artifacts: [], fileInfo: {}, createdAt: '', updatedAt: '', doneAt: null, history: [], titleSource: null, flag: null, setup: null };
    const green = tasksGreen(
      [
        { ...base, id: 'a', kind: 'task', title: 'Today', status: 'open', due: '2026-12-09' },
        { ...base, id: 'b', kind: 'task', title: 'Later', status: 'open', due: '2026-12-12' },
        { ...base, id: 'c', kind: 'task', title: 'Done', status: 'done', due: '2026-12-01' },
        { ...base, id: 'd', kind: 'initiative', title: 'Init', status: 'open', due: '2026-12-01' },
      ],
      new Date(2026, 11, 9, 12),
    );
    expect(green.map((g) => g.text)).toEqual(['Today is due today']);
  });
});

describe('item files', () => {
  it('reads a file in a thread’s folder, and nothing outside it', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'I' })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'E', parentId: init.id })).json();
    const folder = path.join(dir, 'projects', 'I', 'E');
    writeFileSync(path.join(folder, 'plan.md'), '# Plan');
    writeFileSync(path.join(dir, 'secret.txt'), 'no');
    symlinkSync(path.join(dir, 'secret.txt'), path.join(folder, 'link.txt'));
    const read = (p: string) => call('GET', `/api/items/${thread.id}/file?path=${encodeURIComponent(p)}`);
    expect((await read('plan.md')).json()).toMatchObject({ path: 'plan.md', text: '# Plan', binary: false });
    expect((await read('../../../secret.txt')).statusCode).toBe(404);
    expect((await read(path.join(dir, 'secret.txt'))).statusCode).toBe(404);
    expect((await read('link.txt')).statusCode).toBe(404);
    expect((await read('missing.md')).statusCode).toBe(404);
  });
});
