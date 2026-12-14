import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';
import { useRepos } from './envs.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let built: App;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-mcp-'));
  const origin = path.join(dir, 'origin');
  mkdirSync(origin);
  writeFileSync(path.join(origin, 'README.md'), 'root\n');
  git(dir, 'init', '-q', '-b', 'main', origin);
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'first');
  git(dir, 'clone', '-q', origin, path.join(dir, 'app'));
  const fakeClaude = path.join(dir, 'fake-claude');
  writeFileSync(fakeClaude, '#!/bin/sh\necho "FAKE $*"\nwhile read line; do echo "got:$line"; done\n', { mode: 0o755 });
  built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, claudeBin: fakeClaude });
  const settings = (await call('GET', '/api/settings')).json();
  void settings;
  await useRepos(call, [{ id: 'app', name: 'app', path: path.join(dir, 'app'), branchPrefix: 't/' }]);
});

afterEach(async () => {
  await built.agents.settled();
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

/** A chat, and a way to send its connector JSON-RPC with its token. */
async function chat() {
  const s = (await call('POST', '/api/agents/chats', { question: 'Plan my day', folder: dir })).json();
  const sessionDir = path.join(dir, 'data', 'sessions', s.id);
  const config = JSON.parse(readFileSync(path.join(sessionDir, 'mcp.json'), 'utf8'));
  const token = config.mcpServers.workbench.env.WORKBENCH_TOKEN as string;
  let n = 0;
  const rpc = (method: string, params?: object, t = token) =>
    built.app.inject({ method: 'POST', url: `/api/mcp/${s.id}`, headers: { ...headers, 'x-workbench-token': t }, payload: { jsonrpc: '2.0', id: ++n, method, ...(params ? { params } : {}) } });
  const tool = async (name: string, args: object) => {
    const r = (await rpc('tools/call', { name, arguments: args })).json().result;
    return { text: r.content[0].text as string, isError: r.isError === true };
  };
  return { s, sessionDir, config, token, rpc, tool };
}

describe('Workbench connector', () => {
  it('is given to every session, with reading and adding allowed and starting an agent asked', async () => {
    const { sessionDir, config } = await chat();
    const server = config.mcpServers.workbench;
    expect(server.command).toBe(process.execPath);
    expect(existsSync(server.args[0])).toBe(true);
    expect(server.env.WORKBENCH_PORT).toBe(String(PORT));
    expect(readFileSync(path.join(sessionDir, 'open.sh'), 'utf8')).toContain(`--mcp-config '${path.join(sessionDir, 'mcp.json')}'`);
    const perms = JSON.parse(readFileSync(path.join(sessionDir, 'claude-settings.json'), 'utf8')).permissions;
    expect(perms).toEqual({
      allow: ['mcp__workbench__find_items', 'mcp__workbench__propose_tasks', 'mcp__workbench__add_item', 'mcp__workbench__record_clarification', 'mcp__workbench__add_work_item', 'mcp__workbench__update_work_item', 'mcp__workbench__update_item', 'mcp__workbench__finish_work'],
      ask: ['mcp__workbench__start_agent', 'mcp__workbench__create_ticket', 'mcp__workbench__mark_ready'],
    });
  });

  it('speaks MCP, only with the session’s token', async () => {
    const { s, rpc, token } = await chat();
    const init = (await rpc('initialize', { protocolVersion: '2025-06-18' })).json();
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'workbench' }, capabilities: { tools: {} } });
    expect(init.result.instructions).toContain('find_items');
    const tools = (await rpc('tools/list')).json().result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(['find_items', 'propose_tasks', 'add_item', 'start_agent']);
    expect(tools[3].inputSchema.properties.repo.enum).toEqual(['app']);
    expect((await rpc('nope')).json().error.code).toBe(-32601);
    // A notification gets no answer.
    const note = await built.app.inject({ method: 'POST', url: `/api/mcp/${s.id}`, headers: { ...headers, 'x-workbench-token': token }, payload: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    expect(note.statusCode).toBe(204);
    expect((await rpc('tools/list', undefined, 'f'.repeat(48))).statusCode).toBe(403);
    // Once Claude exits, its token is gone.
    await call('POST', `/api/agents/sessions/${s.id}/close`);
    await built.agents.settled();
    await new Promise((r) => setTimeout(r, 300));
    expect((await rpc('tools/list')).statusCode).toBe(403);
  });

  it('finds items, proposes tasks, and adds only what you keep', async () => {
    const { s, tool } = await chat();
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Draft swap' })).json();
    const doc = (await call('POST', '/api/items', { kind: 'task', title: 'Review Marcelo’s doc', parentId: init.id, notes: 'Earlier note' })).json();

    const found = JSON.parse((await tool('find_items', { query: 'draft swap' })).text);
    expect(found.map((f: { title: string }) => f.title)).toEqual(['Draft swap', 'Review Marcelo’s doc']);
    expect(found[1].parent).toEqual({ id: init.id, title: 'Draft swap' });
    expect((await tool('find_items', { query: 'zebra' })).text).toMatch(/No items match/);

    // A task can't be a parent: the whole batch is refused, saying why.
    const bad = await tool('propose_tasks', { summary: 'x', tasks: [{ title: 'A' }, { title: 'B', parentId: doc.id }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('use addToId');
    expect((await call('GET', '/api/proposals')).json()).toEqual([]);

    const ok = await tool('propose_tasks', {
      summary: 'Follow-ups from Slack',
      tasks: [
        { title: 'Write swap migration', parentId: init.id, jira: ['SNAP-1'], due: '2026-12-12', reason: 'Marcelo asked' },
        { title: 'Reply with comments', addToId: doc.id, notes: 'Two questions on rollback', urls: ['https://example.slack.com/archives/D1/p1'] },
        { title: 'Unwanted' },
      ],
    });
    expect(ok.isError).toBe(false);
    expect(ok.text).toContain('nothing has changed yet');
    const [p] = (await call('GET', '/api/proposals')).json();
    expect(p).toMatchObject({ status: 'open', summary: 'Follow-ups from Slack', sessionId: s.id });
    expect(built.lights.signal('assistant').green.map((g) => g.key)).toContain(`proposal:${p.id}`);
    // The two it had, and the project holding the checkout.
    expect((await call('GET', '/api/items')).json()).toHaveLength(3);

    // Keep two, renaming one.
    const applied = (await call('POST', `/api/proposals/${p.id}/apply`, { rows: [{ id: p.rows[0].id, title: 'Write the swap migration' }, { id: p.rows[1].id }] })).json();
    expect(applied).toMatchObject({ status: 'applied', result: 'Added 1 task, added to 1 item.' });
    const items = (await call('GET', '/api/items')).json();
    const made = items.find((i: { title: string }) => i.title === 'Write the swap migration');
    expect(made).toMatchObject({ parentId: init.id, due: '2026-12-12' });
    expect(made.links.map((l: { type: string; key?: string; sessionId?: string }) => l.key ?? l.sessionId)).toEqual(['SNAP-1', s.id]);
    const updated = items.find((i: { id: string }) => i.id === doc.id);
    expect(updated.notes).toMatch(/^Earlier note\n\n\d{4}-\d\d-\d\d, from .*: Reply with comments\nTwo questions on rollback$/);
    expect(updated.links.some((l: { url?: string }) => l.url === 'https://example.slack.com/archives/D1/p1')).toBe(true);
    expect(items.some((i: { title: string }) => i.title === 'Unwanted')).toBe(false);
    expect(built.lights.signal('assistant').green.map((g) => g.key)).not.toContain(`proposal:${p.id}`);
    expect((await call('POST', `/api/proposals/${p.id}/dismiss`)).statusCode).toBe(409);
  });

  it('adds an item inside a project, initiative or thread, making a thread an initiative', async () => {
    const { tool } = await chat();
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'Snap' })).json();
    const init = (await call('POST', '/api/items', { kind: 'thread', title: 'Draft swap', parentId: proj.id })).json();
    const r = await tool('add_item', { title: 'Swap rules', parentId: init.id, description: 'Which cards can swap' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Made “Swap rules”');
    const items = (await call('GET', '/api/items')).json();
    expect(items.find((i: { title: string }) => i.title === 'Swap rules')).toMatchObject({ kind: 'thread', parentId: init.id, notes: 'Which cards can swap' });
    expect(items.find((i: { id: string }) => i.id === init.id).kind).toBe('initiative');
    expect(readFileSync(path.join(dir, 'data', 'projects', 'Snap', 'Draft-swap', 'Swap-rules', 'about.md'), 'utf8')).toContain('Which cards can swap');
    expect((await tool('add_item', { title: 'Loose', parentId: proj.id })).isError).toBe(false);
    expect((await tool('add_item', { title: 'Nowhere', parentId: 'nope' })).isError).toBe(true);
    expect((await tool('add_item', { title: '', parentId: init.id })).isError).toBe(true);
  });

  it('gives a thread’s chat its tasks.md, not propose_tasks', async () => {
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Home' })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Kitchen', parentId: init.id })).json();
    await call('POST', `/api/items/${thread.id}/task-list`, { op: 'add', text: 'Buy a knife' });
    const s = (await call('POST', `/api/items/${thread.id}/chat`)).json();
    const sessionDir = path.join(dir, 'data', 'sessions', s.id);
    const rules = readFileSync(path.join(sessionDir, 'system.txt'), 'utf8');
    expect(rules).toContain('When I say "add it to my tasks"');
    expect(rules).toContain('- [ ] Buy a knife');
    expect(rules).toContain('never put them on “Home”');
    const token = JSON.parse(readFileSync(path.join(sessionDir, 'mcp.json'), 'utf8')).mcpServers.workbench.env.WORKBENCH_TOKEN as string;
    const rpc = (method: string, params?: object) => built.app.inject({ method: 'POST', url: `/api/mcp/${s.id}`, headers: { ...headers, 'x-workbench-token': token }, payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } });
    const names = (await rpc('tools/list')).json().result.tools.map((t: { name: string }) => t.name);
    expect(names).not.toContain('propose_tasks');
    expect(names).toContain('add_item');
    const r = (await rpc('tools/call', { name: 'propose_tasks', arguments: { summary: 'x', tasks: [{ title: 'y' }] } })).json().result;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('tasks.md');
    await call('POST', `/api/agents/sessions/${s.id}/close`);
  });

  /** A thread's own chat (in its folder), with a way to call its connector's tools. */
  async function threadChat(threadId: string) {
    const s = (await call('POST', `/api/items/${threadId}/chat`)).json();
    const sessionDir = path.join(dir, 'data', 'sessions', s.id);
    const token = JSON.parse(readFileSync(path.join(sessionDir, 'mcp.json'), 'utf8')).mcpServers.workbench.env.WORKBENCH_TOKEN as string;
    const rpc = (method: string, params?: object) => built.app.inject({ method: 'POST', url: `/api/mcp/${s.id}`, headers: { ...headers, 'x-workbench-token': token }, payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } });
    const tool = async (name: string, args: object) => {
      const r = (await rpc('tools/call', { name, arguments: args })).json().result;
      return { text: r.content[0].text as string, isError: r.isError === true };
    };
    return { s, sessionDir, rpc, tool };
  }

  it('lets a thread’s chat write its work items, as drafts in a Jira project, and only its own', async () => {
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'Snap' })).json();
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Draft swap', parentId: proj.id })).json();
    const other = (await call('POST', '/api/items', { kind: 'thread', title: 'Other', parentId: proj.id })).json();
    const { s, sessionDir, rpc, tool } = await threadChat(thread.id);
    expect(readFileSync(path.join(sessionDir, 'system.txt'), 'utf8')).toContain('## Work items');
    const names = (await rpc('tools/list')).json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['add_work_item', 'update_work_item', 'create_ticket']));
    // A plain chat doesn't get them.
    const plain = (await (await chat()).rpc('tools/list')).json().result.tools.map((t: { name: string }) => t.name);
    expect(plain).not.toContain('add_work_item');

    expect((await tool('add_work_item', { title: 'Swap rules' })).isError).toBe(true);
    const r = await tool('add_work_item', { title: 'Build the swap rules', brief: '## Goal\nCards swap.' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('a draft until it has a Jira ticket');
    let items = (await call('GET', '/api/items')).json();
    const w = items.find((i: { title: string }) => i.title === 'Build the swap rules');
    expect(w).toMatchObject({ kind: 'task', parentId: thread.id, notes: '## Goal\nCards swap.', workItem: true, stage: 'todo' });
    expect(items.find((i: { id: string }) => i.id === thread.id).reached).toBe('execution');

    expect((await tool('update_work_item', { id: w.id, brief: 'Better brief' })).text).toContain('Updated');
    items = (await call('GET', '/api/items')).json();
    expect(items.find((i: { id: string }) => i.id === w.id).notes).toBe('Better brief');
    // Someone else's work item, or a task that isn't one, is refused.
    const theirs = (await call('POST', '/api/items', { kind: 'task', title: 'Theirs', parentId: other.id, workItem: true })).json();
    expect((await tool('update_work_item', { id: theirs.id, title: 'Mine now' })).isError).toBe(true);

    // A draft can't be ready, and its ticket needs Jira.
    expect((await call('PUT', `/api/items/${w.id}`, { stage: 'ready' })).json().error).toBe('Create its Jira ticket first.');
    const t = await tool('create_ticket', { id: w.id, project: 'SNAP' });
    expect(t.isError).toBe(true);
    expect(t.text).toMatch(/Jira/);
    await call('POST', `/api/agents/sessions/${s.id}/close`);
  });

  it('lets a project’s chat write the work of the threads inside it, and mark it ready', async () => {
    const projId = (await call('GET', '/api/items')).json().find((i: { kind: string; title: string }) => i.kind === 'project' && i.title === 'Code').id;
    await call('PUT', `/api/items/${projId}`, { setup: { tickets: 'none' } });
    const parent = (await call('POST', '/api/items', { kind: 'thread', title: 'Queue test', parentId: projId })).json();
    const leaf = (await call('POST', '/api/items', { kind: 'thread', title: 'Leaf', parentId: parent.id })).json();
    const elsewhere = (await call('POST', '/api/items', { kind: 'project', title: 'Elsewhere' })).json();
    const outside = (await call('POST', '/api/items', { kind: 'thread', title: 'Outside', parentId: elsewhere.id })).json();
    const theirs = (await call('POST', '/api/items', { kind: 'task', title: 'Theirs', parentId: outside.id, workItem: true })).json();
    const { s, sessionDir, rpc, tool } = await threadChat(projId);
    expect(readFileSync(path.join(sessionDir, 'system.txt'), 'utf8')).toContain('From this project’s chat you write the work');
    const names = (await rpc('tools/list')).json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['add_work_item', 'update_work_item', 'update_item', 'mark_ready']));

    // A project holds no work items itself: it needs a parentId, inside it.
    expect((await tool('add_work_item', { title: 'Nowhere', brief: 'x' })).isError).toBe(true);
    expect((await tool('add_work_item', { parentId: outside.id, title: 'Not mine', brief: 'x' })).isError).toBe(true);
    const made = await tool('add_work_item', { parentId: leaf.id, title: 'Tidy the README', brief: 'One sentence.' });
    expect(made.text).toContain('on “Leaf”');
    const id = made.text.match(/id ([\w-]+)/)![1];
    expect((await tool('update_work_item', { id, brief: 'Two sentences.' })).text).toContain('Updated');
    expect((await tool('update_work_item', { id: theirs.id, title: 'Mine now' })).isError).toBe(true);

    expect((await tool('update_item', { id: parent.id, title: 'Queue trial', description: 'Trying the queue.' })).text).toContain('Queue trial');
    expect((await tool('update_item', { id: outside.id, title: 'Mine now' })).isError).toBe(true);
    expect((await tool('update_item', { id, title: 'Not a thread' })).isError).toBe(true);

    expect((await tool('mark_ready', { id })).text).toContain('ready to go');
    expect((await tool('mark_ready', { id: theirs.id })).isError).toBe(true);
    const items = (await call('GET', '/api/items')).json();
    expect(items.find((i: { id: string }) => i.id === id)).toMatchObject({ parentId: leaf.id, notes: 'Two sentences.', stage: 'ready' });
    expect(items.find((i: { id: string }) => i.id === parent.id)).toMatchObject({ title: 'Queue trial', notes: 'Trying the queue.' });
    expect(items.find((i: { id: string }) => i.id === outside.id).title).toBe('Outside');
    await call('POST', `/api/agents/sessions/${s.id}/close`);
  });

  it('marks a project’s own work item ready, and the queue starts it once it’s on', async () => {
    const projId = (await call('GET', '/api/items')).json().find((i: { kind: string; title: string }) => i.kind === 'project' && i.title === 'Code').id;
    await call('PUT', `/api/items/${projId}`, { setup: { tickets: 'none' } });
    const thread = (await call('POST', '/api/items', { kind: 'thread', title: 'Login', parentId: projId })).json();
    const { s, tool } = await threadChat(thread.id);
    const made = await tool('add_work_item', { title: 'Fix the login bug', brief: 'Find it and fix it.' });
    expect(made.text).not.toContain('draft');
    expect((await tool('create_ticket', { id: made.text.match(/id ([\w-]+)/)![1] })).text).toContain('needs no ticket');
    const w = (await call('GET', '/api/items')).json().find((i: { title: string }) => i.title === 'Fix the login bug');
    expect((await call('PUT', `/api/items/${w.id}`, { stage: 'ready' })).json().stage).toBe('ready');

    // Off: nothing starts.
    expect((await call('POST', '/api/queue/run')).json().started).toEqual([]);
    expect((await call('GET', '/api/queue')).json().projects[projId]).toMatchObject({ on: false, places: [] });
    // On, but no environment opted in: still nothing.
    expect((await call('PUT', `/api/queue/${projId}`, { on: true })).json()).toMatchObject({ on: true, places: [] });
    expect((await call('POST', '/api/queue/run')).json().started).toEqual([]);
    // Its worktrees opt in: it starts there.
    await useRepos(call, [{ id: 'app', name: 'app', path: path.join(dir, 'app'), branchPrefix: 't/', queueWorktrees: true }]);
    expect((await call('GET', '/api/queue')).json().projects[projId]).toMatchObject({ on: true, places: [{ repoId: 'app', inPlace: false }] });
    expect((await call('POST', '/api/queue/run')).json().started).toEqual([w.id]);
    expect((await call('GET', '/api/queue')).json().projects[projId].recent).toMatchObject([{ itemId: w.id, repoId: 'app', inPlace: false }]);
    await built.agents.settled();
    const agent = (await call('GET', '/api/agents')).json().find((x: { kind: string; itemId: string }) => x.kind === 'agent' && x.itemId === w.id);
    expect(agent).toMatchObject({ repoId: 'app', inPlace: false, status: 'ready' });
    expect(agent.prompt).toContain('Find it and fix it.');
    expect((await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === w.id).stage).toBe('doing');
    // Started once: it's off the queue.
    expect((await call('POST', '/api/queue/run')).json().started).toEqual([]);
    await call('POST', `/api/agents/sessions/${s.id}/close`);
  });

  it('starts an agent session from a chat, linked to the task', async () => {
    const { tool } = await chat();
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Fix the login bug' })).json();
    expect((await tool('start_agent', { repo: 'nope', instructions: 'x' })).text).toContain('Repos: app');
    const r = await tool('start_agent', { repo: 'app', itemId: task.id, instructions: 'Find and fix the login bug.' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Started “Fix the login bug”');
    await built.agents.settled();
    const agent = (await call('GET', '/api/agents')).json().find((x: { kind: string }) => x.kind === 'agent');
    expect(agent).toMatchObject({ title: 'Fix the login bug', itemId: task.id, status: 'ready' });
    expect(agent.prompt).toContain('Find and fix the login bug.');
    const linked = (await call('GET', '/api/items')).json().find((i: { id: string }) => i.id === task.id);
    expect(linked.links.some((l: { sessionId?: string }) => l.sessionId === agent.id)).toBe(true);
  });
});

describe('connector shim', () => {
  it('passes each message to Workbench with the token, and answers for it when Workbench is down', async () => {
    const seen: { url?: string; token?: string; host?: string; origin?: string; body: string }[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ url: req.url, token: req.headers['x-workbench-token'] as string, host: req.headers.host, origin: req.headers.origin, body });
        const m = JSON.parse(body);
        if (m.id === undefined) return res.writeHead(204).end();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const shim = path.join(import.meta.dirname, '..', 'src', 'mcpShim.ts');
    const run = (p: number, input: string) =>
      new Promise<string>((resolve) => {
        const child = spawn(process.execPath, [shim], { env: { ...process.env, WORKBENCH_PORT: String(p), WORKBENCH_SESSION: 'sid', WORKBENCH_TOKEN: 'tok' } });
        let out = '';
        child.stdout.on('data', (c) => (out += c));
        child.on('close', () => resolve(out));
        child.stdin.end(input);
      });
    const out = await run(port, '{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    server.close();
    expect(out.trim().split('\n').map((l) => JSON.parse(l))).toEqual([{ jsonrpc: '2.0', id: 1, result: { ok: true } }]);
    expect(seen[0]).toMatchObject({ url: '/api/mcp/sid', token: 'tok', host: `localhost:${port}`, origin: `http://localhost:${port}` });
    expect(seen).toHaveLength(2);
    // Nothing listening: an error for the request, so Claude isn't left waiting.
    const down = JSON.parse((await run(port, '{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n')).trim());
    expect(down).toMatchObject({ id: 2, error: { message: expect.stringContaining('isn’t reachable') } });
  });
});
