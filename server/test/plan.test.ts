import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
const PR = 'https://github.com/o/cube/pull/3';
let dir: string;
let built: App;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const result = (v: unknown) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: v, total_cost_usd: 0.2 });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-plan-'));
  // Stands in for headless claude: logs its arguments and prompt, then answers from a file.
  const fake = path.join(dir, 'fake-claude');
  writeFileSync(fake, `#!/bin/sh\nprintf "%s\\n" "$@" > "${dir}/args"\ncat > "${dir}/prompt"\ncat "${dir}/answer"\n`, { mode: 0o755 });
  // Stands in for gh: one review request.
  const gh = path.join(dir, 'fake-gh');
  const reviews = JSON.stringify([{ url: PR, number: 3, title: 'Add X', repository: { nameWithOwner: 'o/cube' }, author: { login: 'pat' }, updatedAt: '2026-12-09T10:00:00Z', isDraft: false }]);
  writeFileSync(gh, `#!/bin/sh\necho '${reviews}'\n`, { mode: 0o755 });
  built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, bridgeBin: fake, ghBin: gh });
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

async function planned() {
  const started = (await call('POST', '/api/assistant/plan')).json();
  expect(started.running).toBe(true);
  for (let i = 0; i < 100; i++) {
    const s = (await call('GET', '/api/assistant/plan')).json();
    if (!s.running) return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('The plan never finished.');
}

describe('Plan my day', () => {
  it('runs headless, shows only what Workbench knows, proposes missing tasks, and leaves no session', async () => {
    // An initiative: inside a project, holding a thread.
    const proj = (await call('POST', '/api/items', { kind: 'project', title: 'Snap' })).json();
    const init = (await call('POST', '/api/items', { kind: 'initiative', title: 'Draft swap', parentId: proj.id })).json();
    await call('POST', '/api/items', { kind: 'thread', title: 'Rules', parentId: init.id });
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Write the migration', parentId: init.id, due: '2020-01-01' })).json();
    writeFileSync(
      path.join(dir, 'answer'),
      result({
        summary: 'A review and an overdue task.',
        attention: [
          { ref: `review:${PR}`, why: 'Pat is blocked', action: 'Review it before standup', when: 'now' },
          { ref: `task:${task.id}`, why: 'Overdue', action: 'Finish the migration', when: 'today' },
          { ref: 'task:made-up', why: 'x', action: 'x', when: 'now' },
          { ref: `review:${PR}`, why: 'again', action: 'again', when: 'today' },
        ],
        schedule: [
          { start: '13:00', end: '15:00', label: 'Focus: migration', ref: `task:${task.id}` },
          { start: '09:30', end: '10:00', label: 'Review', ref: `review:${PR}` },
          { start: '25:00', end: '26:00', label: 'bad' },
        ],
        newTasks: [{ title: 'Reply to Sam', parentId: init.id }, { title: 'Bad parent', parentId: task.id }],
      }),
    );
    const s = await planned();
    expect(s.error).toBeNull();
    expect(s.detail).toMatch(/^sonnet · .*\$0\.200$/);
    expect(s.plan.summary).toBe('A review and an overdue task.');
    expect(s.plan.attention.map((e: { source: { ref: string; url: string | null; title: string } }) => [e.source.ref, e.source.title, e.source.url])).toEqual([
      [`task:${task.id}`, 'Write the migration', null],
      [`review:${PR}`, 'o/cube#3 Add X', PR],
    ]);
    // Ordered by score, each with its parts.
    const [t, r] = s.plan.attention;
    expect(t.score.parts.map((p: { label: string }) => p.label)).toContain('“Draft swap”: medium importance (not set)');
    expect(t.score.parts).toContainEqual(expect.objectContaining({ points: 30 }));
    expect(r.score.parts[0]).toEqual({ label: 'pat is waiting on your review', points: 15 });
    expect(t.score.total).toBeGreaterThan(r.score.total);
    expect(s.plan.schedule.map((b: { start: string }) => b.start)).toEqual(['09:30', '13:00']);

    // The prompt lists what it may point at; the run may read Jira and Slack, never write.
    const prompt = readFileSync(path.join(dir, 'prompt'), 'utf8');
    expect(prompt).toContain(`[task:${task.id}] Write the migration (overdue (due 2020-01-01); under “Draft swap”)`);
    expect(prompt).toContain(`[review:${PR}] o/cube#3 Add X`);
    expect(prompt).toContain(`- ${init.id}: Draft swap`);
    const args = readFileSync(path.join(dir, 'args'), 'utf8').split('\n');
    const allowed = args[args.indexOf('--allowedTools') + 1]!;
    const blocked = args[args.indexOf('--disallowedTools') + 1]!;
    expect(allowed).toContain('mcp__claude_ai_Atlassian_MCP__getJiraIssue');
    expect(allowed).toContain('mcp__claude_ai_Slack__slack_read_thread');
    expect(allowed).not.toContain('transitionJiraIssue');
    expect(blocked).toContain('mcp__claude_ai_Atlassian_MCP__transitionJiraIssue');
    expect(blocked).toContain('mcp__claude_ai_Slack__slack_send_message');
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');

    // The good suggestion waits as a proposal; the bad one is dropped.
    const [p] = (await call('GET', '/api/proposals')).json();
    expect(s.plan.proposalId).toBe(p.id);
    expect(p).toMatchObject({ sessionId: null, rows: [{ title: 'Reply to Sam', parentId: init.id }] });

    // No session was made, and the Assistant tab lights up.
    expect((await call('GET', '/api/agents')).json()).toEqual([]);
    expect(built.lights.signal('assistant').green.map((g) => g.key)).toContain(`plan:${s.finishedAt}`);

    // A failed run keeps the last plan, and says why.
    writeFileSync(path.join(dir, 'answer'), 'oops');
    const failed = await planned();
    expect(failed.plan.summary).toBe('A review and an overdue task.');
    expect(failed.error).toMatch(/no JSON/);

    // The plan model is a setting; the plan survives a restart.
    const settings = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...settings, agents: { ...settings.agents, planModel: 'opus' } });
    await built.app.close();
    built = await buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, bridgeBin: path.join(dir, 'fake-claude'), ghBin: path.join(dir, 'fake-gh') });
    expect((await call('GET', '/api/assistant/plan')).json()).toMatchObject({ running: false, plan: { summary: 'A review and an overdue task.' } });
    writeFileSync(path.join(dir, 'answer'), result({ summary: 'ok', attention: [], schedule: [] }));
    await planned();
    const again = readFileSync(path.join(dir, 'args'), 'utf8').split('\n');
    expect(again[again.indexOf('--model') + 1]).toBe('opus');
  });

  it('marks entries done or ignored, keeps the marks, and clears one pressed again', async () => {
    writeFileSync(path.join(dir, 'answer'), result({ summary: 's', attention: [{ ref: `review:${PR}`, why: 'w', action: 'a', when: 'now' }], schedule: [], newTasks: [] }));
    await planned();
    const ref = `review:${PR}`;
    expect((await call('POST', '/api/assistant/plan/mark', { ref, mark: 'done' })).json().plan.marks).toEqual({ [ref]: 'done' });
    expect((await call('POST', '/api/assistant/plan/mark', { ref, mark: 'ignored' })).json().plan.marks).toEqual({ [ref]: 'ignored' });
    expect((await call('POST', '/api/assistant/plan/mark', { ref, mark: 'bogus' })).statusCode).toBe(400);
    expect((await call('POST', '/api/assistant/plan/mark', { ref: 'task:nope', mark: 'done' })).statusCode).toBe(404);
    expect((await call('GET', '/api/assistant/plan')).json().plan.marks).toEqual({ [ref]: 'ignored' });
    expect((await call('POST', '/api/assistant/plan/mark', { ref, mark: null })).json().plan.marks).toEqual({});
  });

  it('puts what you tag on the plan: at once without a run, and in every plan until you’re done', async () => {
    const task = (await call('POST', '/api/items', { kind: 'task', title: 'Write the doc' })).json();
    const ref = `task:${task.id}`;
    // Only things the plan can show.
    expect((await call('POST', '/api/today', { ref: 'session:x' })).statusCode).toBe(400);
    expect((await call('POST', '/api/today', { ref: 'task:nope' })).statusCode).toBe(404);
    expect((await call('POST', '/api/today', { ref })).json().tags).toEqual([{ ref, day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);

    // Claude is told, and what it leaves out is added anyway, scored higher.
    writeFileSync(path.join(dir, 'answer'), result({ summary: 's', attention: [{ ref: `review:${PR}`, why: 'w', action: 'a', when: 'now' }], schedule: [], newTasks: [] }));
    const s = await planned();
    expect(readFileSync(path.join(dir, 'prompt'), 'utf8')).toContain(`I tagged these for today; each must be in attention, with a when, why and next step:\n- [${ref}]`);
    const added = s.plan.attention.find((e: { source: { ref: string } }) => e.source.ref === ref);
    expect(added).toMatchObject({ added: true, when: 'today', why: 'You tagged it for today.' });
    expect(added.score.parts).toContainEqual({ label: 'you tagged it for today', points: 25 });

    // Tagging into today's plan needs no run: the review gets the tag's points in place.
    const runs = readFileSync(path.join(dir, 'args'), 'utf8');
    const review = `review:${PR}`;
    const before = s.plan.attention.find((e: { source: { ref: string } }) => e.source.ref === review).score.total;
    const tagged = (await call('POST', '/api/today', { ref: review })).json();
    const entry = tagged.plan.attention.find((e: { source: { ref: string } }) => e.source.ref === review);
    expect(entry.tagged).toBeTruthy();
    expect(entry.added).toBeUndefined();
    expect(entry.score.total).toBe(Math.min(100, before + 25));
    expect(readFileSync(path.join(dir, 'args'), 'utf8')).toBe(runs);

    // Untagging: an entry only there for the tag leaves; one Claude wrote up stays, without the points.
    const untagged = (await call('POST', '/api/today/remove', { ref })).json();
    expect(untagged.plan.attention.some((e: { source: { ref: string } }) => e.source.ref === ref)).toBe(false);
    // Marking ✓ ends a tag, and the entry stays.
    const marked = (await call('POST', '/api/assistant/plan/mark', { ref: review, mark: 'done' })).json();
    expect(marked.tags).toEqual([]);
    expect(marked.plan.attention.some((e: { source: { ref: string } }) => e.source.ref === review)).toBe(true);
  });
});
