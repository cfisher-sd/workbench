import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
const SITE = 'https://example.atlassian.net';
const TOKEN = 'secret-token-1234567890';

interface FakeIssue {
  summary: string;
  cat: 'new' | 'indeterminate' | 'done';
  mine: boolean;
  level?: number;
  parent?: string;
}

/** A tiny Jira: /myself, enhanced search (assigned-to-me or key in (...)) and issue by key. */
function fakeJira(issues: Record<string, FakeIssue>) {
  const calls: { url: string; auth: string | null }[] = [];
  const created: { fields: Record<string, unknown> }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const toApi = (key: string) => {
    const i = issues[key]!;
    return {
      key,
      fields: {
        summary: i.summary,
        updated: '2026-12-08T00:00:00.000+0000',
        status: { name: i.cat === 'done' ? 'Done' : i.cat === 'new' ? 'To Do' : 'In Progress', statusCategory: { key: i.cat } },
        issuetype: { name: (i.level ?? 0) >= 1 ? 'Epic' : (i.level ?? 0) < 0 ? 'Sub-task' : 'Task', hierarchyLevel: i.level ?? 0 },
        ...(i.parent ? { parent: { key: i.parent } } : {}),
        assignee: i.mine ? { accountId: 'me-1', displayName: 'Me' } : null,
      },
    };
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('authorization');
    calls.push({ url, auth });
    if (auth !== `Basic ${Buffer.from(`me@example.com:${TOKEN}`).toString('base64')}`) return json({ errorMessages: ['nope'] }, 401);
    const u = new URL(url);
    if (u.pathname === '/rest/api/3/myself') return json({ accountId: 'me-1', displayName: 'Me' });
    if (u.pathname === '/rest/api/3/search/jql') {
      const { jql } = JSON.parse(String(init?.body)) as { jql: string };
      const keyList = /^key in \((.*)\)$/.exec(jql);
      const keys = keyList ? keyList[1]!.split(',').filter((k) => issues[k]) : Object.keys(issues).filter((k) => issues[k]!.mine && issues[k]!.cat !== 'done');
      return json({ issues: keys.map(toApi), isLast: true });
    }
    if (u.pathname === '/rest/api/3/issue/createmeta/SNAP/issuetypes') {
      return json({ issueTypes: [{ name: 'Task', subtask: false, hierarchyLevel: 0 }, { name: 'Epic', hierarchyLevel: 1 }, { name: 'Sub-task', subtask: true, hierarchyLevel: -1 }] });
    }
    if (u.pathname === '/rest/api/3/issue' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { fields: { project: { key: string }; summary: string; issuetype: { name: string }; parent?: { key: string }; assignee?: { accountId: string } } };
      if (body.fields.project.key !== 'SNAP') return json({ errorMessages: ['No project'] }, 400);
      created.push(body);
      const key = `SNAP-${100 + created.length}`;
      issues[key] = { summary: body.fields.summary, cat: 'new', mine: body.fields.assignee?.accountId === 'me-1', level: body.fields.issuetype.name === 'Epic' ? 1 : 0, ...(body.fields.parent ? { parent: body.fields.parent.key } : {}) };
      return json({ id: '1', key }, 201);
    }
    const one = /^\/rest\/api\/3\/issue\/(.+)$/.exec(u.pathname);
    if (one) return issues[one[1]!] ? json(toApi(one[1]!)) : json({}, 404);
    return json({}, 404);
  }) as typeof fetch;
  return { fetchImpl, calls, created };
}

let dir: string;
let built: App;
let jira: ReturnType<typeof fakeJira>;
let issues: Record<string, FakeIssue>;
const secrets = new MemorySecrets();
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-jira-'));
  issues = {
    'SNAP-1': { summary: 'Fix the shop', cat: 'indeterminate', mine: true },
    'SNAP-2': { summary: 'Old bug', cat: 'new', mine: true },
    'SNAP-9': { summary: 'Someone else’s', cat: 'new', mine: false },
  };
  jira = fakeJira(issues);
  await secrets.delete('atlassian-token');
  built = await buildApp({ port: PORT, dataDir: dir, secrets, webDist: path.join(dir, 'none'), launchd: false, fetchImpl: jira.fetchImpl });
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

async function connect() {
  const res = await call('PUT', '/api/jira/credentials', { site: SITE, email: 'me@example.com', token: TOKEN });
  expect(res.statusCode).toBe(200);
  return (await call('POST', '/api/jira/sync')).json();
}

describe('Jira', () => {
  it('validates credentials and never hands the token back', async () => {
    expect((await call('PUT', '/api/jira/credentials', { site: 'http://evil.example', email: 'me@example.com' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/jira/credentials', { site: SITE, email: 'nope' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/jira/credentials', { site: SITE, email: 'me@example.com', token: 'short' })).statusCode).toBe(400);
    await connect();
    const creds = await call('GET', '/api/jira/credentials');
    expect(creds.json()).toEqual({ site: SITE, email: 'me@example.com', tokenSaved: true });
    expect(creds.body).not.toContain(TOKEN);
    expect((await call('GET', '/api/jira')).body).not.toContain(TOKEN);
    for (const f of ['workbench.db', 'workbench.db-wal']) expect((await readFile(path.join(dir, f)).catch(() => Buffer.alloc(0))).includes(TOKEN)).toBe(false);
    expect((await call('POST', '/api/jira/test')).json()).toMatchObject({ ok: true, message: expect.stringContaining('2 open tickets') });
  });

  it('puts assigned tickets in the inbox, and ingests or dismisses them', async () => {
    const state = await connect();
    expect(state).toMatchObject({ configured: true, user: 'Me', error: null });
    expect(state.inbox.sort()).toEqual(['SNAP-1', 'SNAP-2']);

    const task = (await call('POST', '/api/jira/ingest', { key: 'SNAP-1', kind: 'task' })).json();
    expect(task).toMatchObject({ kind: 'task', title: 'Fix the shop', titleSource: 'SNAP-1', links: [{ type: 'jira', key: 'SNAP-1' }] });
    expect((await call('GET', '/api/jira')).json().inbox).toEqual(['SNAP-2']);

    await call('POST', '/api/jira/dismiss', { key: 'SNAP-2' });
    expect((await call('GET', '/api/jira')).json().inbox).toEqual([]);
    expect((await call('POST', '/api/jira/dismiss', { key: 'NOPE-1' })).statusCode).toBe(404);
    expect((await call('POST', '/api/jira/ingest', { key: 'NOPE-1', kind: 'task' })).statusCode).toBe(404);
  });

  it('closes an item when its tickets are done, and reopens it with a flag', async () => {
    await connect();
    const task = (await call('POST', '/api/jira/ingest', { key: 'SNAP-1', kind: 'task' })).json();

    issues['SNAP-1']!.cat = 'done';
    issues['SNAP-1']!.summary = 'Fix the shop, properly';
    await call('POST', '/api/jira/sync');
    let got = (await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === task.id);
    expect(got).toMatchObject({ status: 'done', closedBy: 'jira', title: 'Fix the shop, properly' });

    issues['SNAP-1']!.cat = 'indeterminate';
    await call('POST', '/api/jira/sync');
    got = (await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === task.id);
    expect(got).toMatchObject({ status: 'open', flag: { text: 'Reopened: SNAP-1 moved from Done to In Progress' } });
    const cleared = (await call('POST', `/api/items/${task.id}/flag/clear`)).json();
    expect(cleared.flag).toBeNull();
  });

  it('reports a bad token without leaking it, and disconnect forgets everything', async () => {
    await call('PUT', '/api/jira/credentials', { site: SITE, email: 'me@example.com', token: 'wrong-token-1234567890' });
    const state = (await call('POST', '/api/jira/sync')).json();
    expect(state.error).toContain('401');
    expect(JSON.stringify(state)).not.toContain('wrong-token');
    await call('DELETE', '/api/jira/credentials');
    expect((await call('GET', '/api/jira/credentials')).json().tokenSaved).toBe(false);
    expect((await call('GET', '/api/jira')).json()).toMatchObject({ configured: false, tickets: {}, inbox: [] });
  });

  it('auto-sorts by epic: makes the epic an initiative, files stories under it, and sub-tasks onto their story', async () => {
    issues['EPIC-1'] = { summary: 'Checkout', cat: 'indeterminate', mine: false, level: 1 };
    issues['SNAP-1']!.parent = 'EPIC-1';
    issues['SNAP-2']!.parent = 'EPIC-1';
    issues['SNAP-3'] = { summary: 'Write tests', cat: 'new', mine: true, level: -1, parent: 'SNAP-1' };
    const state = await connect();
    expect(state.tickets['EPIC-1']).toMatchObject({ level: 1, mine: false });
    expect(state.inbox.sort()).toEqual(['SNAP-1', 'SNAP-2', 'SNAP-3']);

    const r = (await call('POST', '/api/jira/sort', { keys: ['SNAP-3', 'SNAP-2', 'SNAP-1'] })).json();
    expect(r.errors).toEqual([]);
    const items = (await call('GET', '/api/items')).json() as { id: string; kind: string; title: string; parentId: string | null; links: { key: string }[] }[];
    const epic = items.find((i) => i.title === 'Checkout')!;
    expect(epic.kind).toBe('initiative');
    const story = items.find((i) => i.title === 'Fix the shop')!;
    expect(story).toMatchObject({ kind: 'task', parentId: epic.id });
    expect(story.links.map((l) => l.key)).toEqual(['SNAP-1', 'SNAP-3']);
    expect(items.find((i) => i.title === 'Old bug')).toMatchObject({ parentId: epic.id });
    expect(items).toHaveLength(3);
    expect((await call('GET', '/api/jira')).json().inbox).toEqual([]);
    expect((await call('POST', '/api/jira/sort', { keys: ['SNAP-1'] })).json().errors).toHaveLength(1);
  });
});

describe('Create in Jira', () => {
  it('suggests the epic above, makes the ticket assigned to you, and links it', async () => {
    issues['SNAP-50'] = { summary: 'Shop epic', cat: 'indeterminate', mine: false, level: 1 };
    await connect();
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Shop', links: [{ type: 'jira', key: 'SNAP-50' }] })).json();
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Bundle prices', notes: 'Line one\nLine two\n\nSecond para', parentId: init.id })).json();
    await call('POST', '/api/jira/sync');

    expect((await call('GET', `/api/items/${task.id}/jira-defaults`)).json()).toEqual({ project: 'SNAP', parent: 'SNAP-50', issueType: 'Task' });
    expect((await call('GET', `/api/items/${init.id}/jira-defaults`)).json()).toEqual({ project: 'SNAP', parent: null, issueType: 'Epic' });
    expect((await call('GET', '/api/jira/issue-types?project=SNAP')).json().map((t: { name: string }) => t.name)).toEqual(['Epic', 'Task', 'Sub-task']);
    expect((await call('GET', '/api/jira/issue-types?project=bad key')).statusCode).toBe(400);

    const res = await call('POST', `/api/items/${task.id}/jira`, { project: 'snap', issueType: 'Task', summary: 'Bundle prices', description: 'Line one\nLine two\n\nSecond para', parent: 'SNAP-50' });
    expect(res.statusCode).toBe(200);
    const { ticket, item } = res.json();
    expect(ticket).toMatchObject({ key: 'SNAP-101', summary: 'Bundle prices', mine: true, parent: 'SNAP-50' });
    expect(item.links).toEqual([expect.objectContaining({ type: 'jira', key: 'SNAP-101' })]);
    const fields = jira.created[0]!.fields as { assignee: unknown; parent: unknown; description: { content: { content: { type: string }[] }[] } };
    expect(fields.assignee).toEqual({ accountId: 'me-1' });
    expect(fields.parent).toEqual({ key: 'SNAP-50' });
    expect(fields.description.content).toHaveLength(2);
    expect(fields.description.content[0]!.content.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text']);
    // Linked, so it isn't news in the inbox.
    expect((await call('GET', '/api/jira')).json().inbox).not.toContain('SNAP-101');

    // Jira's own refusal comes back as the error.
    const bad = await call('POST', `/api/items/${task.id}/jira`, { project: 'NOPE', issueType: 'Task', summary: 'x' });
    expect(bad.statusCode).toBe(502);
    expect(bad.json().error).toContain('No project');
    expect((await call('POST', `/api/items/${task.id}/jira`, { project: 'SNAP', issueType: 'Task', summary: 'x', parent: 'not a key' })).statusCode).toBe(400);
  });
});
