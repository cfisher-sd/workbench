import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { mapIssue } from '../src/jira.ts';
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
  const comments: { key: string; body: unknown }[] = [];
  const moves: { key: string; id: string }[] = [];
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
    const sub = /^\/rest\/api\/3\/issue\/([^/]+)\/(transitions|comment)$/.exec(u.pathname);
    if (sub) {
      const [, key, what] = sub as unknown as [string, string, string];
      if (!issues[key]) return json({}, 404);
      if (what === 'comment') {
        comments.push({ key, body: JSON.parse(String(init?.body)).body });
        return json({ id: 'c1' }, 201);
      }
      if (init?.method === 'POST') {
        const id = JSON.parse(String(init.body)).transition.id as string;
        moves.push({ key, id });
        issues[key]!.cat = id === '31' ? 'done' : 'indeterminate';
        return new Response(null, { status: 204 });
      }
      return json({
        transitions: [
          { id: '21', name: 'Start', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
          { id: '31', name: 'Done', to: { name: 'Done', statusCategory: { key: 'done' } } },
        ],
      });
    }
    const one = /^\/rest\/api\/3\/issue\/(.+)$/.exec(u.pathname);
    if (one && issues[one[1]!] && u.searchParams.get('fields')?.includes('description')) {
      const base = toApi(one[1]!);
      const para = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
      const comments = Array.from({ length: 7 }, (_, i) => ({ author: { displayName: `Person ${i}` }, created: `2026-12-0${i + 1}T10:00:00.000+0000`, body: para(`Comment ${i}`) }));
      return json({ ...base, fields: { ...base.fields, description: para(`Steps for ${one[1]}`), comment: { comments } } });
    }
    if (one) return issues[one[1]!] ? json(toApi(one[1]!)) : json({}, 404);
    return json({}, 404);
  }) as typeof fetch;
  return { fetchImpl, calls, created, comments, moves };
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
  // Stands in for headless claude (Slack replies): logs its arguments and prompt, answers from a file.
  const fake = path.join(dir, 'fake-claude');
  writeFileSync(fake, `#!/bin/sh\nprintf "%s\\n" "$@" > "${dir}/args"\ncat > "${dir}/prompt"\ncat "${dir}/answer"\n`, { mode: 0o755 });
  built = await buildApp({ port: PORT, dataDir: dir, secrets, webDist: path.join(dir, 'none'), launchd: false, fetchImpl: jira.fetchImpl, bridgeBin: fake });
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
    // An epic sorted on its own becomes a folder at the top: a project.
    expect(epic.kind).toBe('project');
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

describe('Starting work on a ticket', () => {
  it('moves a To Do ticket to In Progress, and leaves one that’s further along', async () => {
    await connect();
    const started = (await call('POST', '/api/jira/start', { key: 'SNAP-2' })).json();
    expect(started.moved).toBe(true);
    expect(started.ticket.category).toBe('indeterminate');
    expect(jira.moves).toEqual([{ key: 'SNAP-2', id: '21' }]);
    expect((await call('GET', '/api/jira')).json().tickets['SNAP-2'].status).toBe('In Progress');
    // Already in progress (and anything done): nothing to move.
    expect((await call('POST', '/api/jira/start', { key: 'SNAP-1' })).json().moved).toBe(false);
    expect((await call('POST', '/api/jira/start', { key: 'SNAP-2' })).json().moved).toBe(false);
    expect(jira.moves).toHaveLength(1);
    expect((await call('POST', '/api/jira/start', { key: 'nope' })).statusCode).toBe(400);
  });
});

describe('Wrap up', () => {
  it('drafts follow-ups when you mark a task done, and sends each only when you press it', async () => {
    await connect();
    const slackLink = 'https://sd.enterprise.slack.com/archives/C0123/p1765100000000100?thread_ts=1765000000.000200&cid=C0123';
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Fix the shop', links: [{ type: 'jira', key: 'SNAP-1' }, { type: 'jira', key: 'SNAP-2' }, { type: 'url', url: slackLink, label: 'Pat in #shop' }] })).json();
    expect((await call('PUT', `/api/items/${task.id}`, { status: 'done' })).json().status).toBe('done');
    const [w] = (await call('GET', '/api/wrapups')).json();
    expect(w).toMatchObject({ trigger: 'done', itemId: task.id, closeTask: null, pr: null });
    expect(w.jira.map((j: { key: string; status: string; comment: string }) => [j.key, j.status, j.comment])).toEqual([
      ['SNAP-1', 'In Progress', 'Done: Fix the shop'],
      ['SNAP-2', 'To Do', 'Done: Fix the shop'],
    ]);
    // The thread the linked reply is in.
    expect(w.slack).toEqual([expect.objectContaining({ channelId: 'C0123', threadTs: '1765000000.000200', text: 'This is done: Fix the shop' })]);
    expect(built.lights.signal('assistant').green.map((g) => g.key)).toContain(`wrapup:${w.id}`);
    // Nothing went out on its own.
    expect(jira.comments).toEqual([]);
    expect(jira.moves).toEqual([]);

    expect((await call('GET', '/api/jira/transitions?key=SNAP-1')).json().map((t: { id: string; category: string }) => [t.id, t.category])).toEqual([
      ['21', 'indeterminate'],
      ['31', 'done'],
    ]);
    const sent = (await call('POST', `/api/wrapups/${w.id}/jira`, { key: 'SNAP-1', transitionId: '31', transitionName: 'Done', comment: 'Shipped it.' })).json();
    expect(sent.jira[0].result).toBe('Moved to Done, commented');
    expect(jira.moves).toEqual([{ key: 'SNAP-1', id: '31' }]);
    expect(JSON.stringify(jira.comments[0])).toContain('Shipped it.');
    expect((await call('GET', '/api/jira')).json().tickets['SNAP-1'].status).toBe('Done');
    expect((await call('POST', `/api/wrapups/${w.id}/jira`, { key: 'SNAP-1', transitionId: '31', comment: '' })).statusCode).toBe(409);
    expect((await call('POST', `/api/wrapups/${w.id}/jira`, { key: 'SNAP-2', transitionId: null, comment: ' ' })).statusCode).toBe(400);
    expect((await call('POST', `/api/wrapups/${w.id}/jira`, { key: 'SNAP-2', comment: 'Not needed after all.' })).json().jira[1].result).toBe('Commented');

    // The Slack reply: a run whose only tool is Slack's send, with your text as given.
    writeFileSync(path.join(dir, 'answer'), JSON.stringify({ type: 'result', is_error: false, structured_output: { sent: true, link: 'https://sd.enterprise.slack.com/archives/C0123/p1765200000000100' } }));
    const replied = (await call('POST', `/api/wrapups/${w.id}/slack`, { index: 0, text: 'Fixed, thanks Pat!' })).json();
    expect(replied.slack[0].result).toBe('Replied: https://sd.enterprise.slack.com/archives/C0123/p1765200000000100');
    const args = readFileSync(path.join(dir, 'args'), 'utf8').split('\n');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__claude_ai_Slack__slack_send_message');
    expect(args[args.indexOf('--disallowedTools') + 1]).not.toContain('slack_send_message,');
    expect(readFileSync(path.join(dir, 'prompt'), 'utf8')).toContain('{"channel_id":"C0123","thread_ts":"1765000000.000200","message":"Fixed, thanks Pat!"}');
    // Every step done: it closes itself and the light goes out.
    expect(replied.status).toBe('closed');
    expect(built.lights.signal('assistant').green.map((g) => g.key)).not.toContain(`wrapup:${w.id}`);
  });

  it('wraps up on request, offers to close an open task, and says when there’s nothing to do', async () => {
    await connect();
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Old bug', links: [{ type: 'jira', key: 'SNAP-2' }] })).json();
    const w = (await call('POST', '/api/wrapups', { itemId: task.id })).json();
    expect(w).toMatchObject({ trigger: 'manual', closeTask: { itemId: task.id, result: null } });
    // Asking again gives the same one.
    expect((await call('POST', '/api/wrapups', { itemId: task.id })).json().id).toBe(w.id);
    expect((await call('POST', `/api/wrapups/${w.id}/close-task`)).json().closeTask.result).toBe('Marked done');
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === task.id).status).toBe('done');
    // Closing it from the wrap-up doesn't make another.
    expect((await call('GET', '/api/wrapups')).json()).toHaveLength(1);
    expect((await call('POST', `/api/wrapups/${w.id}/dismiss`)).json().status).toBe('closed');

    const bare = (await call('POST', '/api/items', { kind: 'initiative', title: 'Nothing linked' })).json();
    expect((await call('POST', '/api/wrapups', { itemId: bare.id })).json().error).toContain('Nothing to follow up');
    await call('PUT', `/api/items/${bare.id}`, { status: 'done' });
    expect((await call('GET', '/api/wrapups')).json()).toHaveLength(1);
  });
});

describe('Ticket details for agents', () => {
  it('reads descriptions and the newest five comments, skipping tickets Jira can’t find', async () => {
    expect(await built.jira.details(['SNAP-1'])).toEqual([]);
    await connect();
    const d = await built.jira.details(['SNAP-1', 'NOPE-1']);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ key: 'SNAP-1', summary: 'Fix the shop', status: 'In Progress', description: 'Steps for SNAP-1', url: `${SITE}/browse/SNAP-1` });
    expect(d[0]!.comments.map((c) => c.text)).toEqual(['Comment 2', 'Comment 3', 'Comment 4', 'Comment 5', 'Comment 6']);
    expect(d[0]!.comments[0]).toMatchObject({ author: 'Person 2', created: '2026-12-03' });
  });
});

describe('mapIssue', () => {
  it('reads priority and due date, and leaves a bad date out', () => {
    const t = mapIssue({ key: 'SNAP-9', fields: { summary: 's', priority: { name: 'High' }, duedate: '2026-12-12' } }, 'https://x.atlassian.net', null)!;
    expect([t.priority, t.due]).toEqual(['High', '2026-12-12']);
    const bare = mapIssue({ key: 'SNAP-9', fields: { duedate: 'soon' } }, 'https://x.atlassian.net', null)!;
    expect([bare.priority, bare.due]).toEqual([null, null]);
  });
});
