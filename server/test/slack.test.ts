import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { bridgeArgs, parseBridgeOutput } from '../src/claudeBridge.ts';
import { MemorySecrets } from '../src/secrets.ts';

const PORT = 4999;
const HOST = `localhost:${PORT}`;
const headers = { host: HOST, origin: `http://${HOST}` };
let dir: string;
let built: App;
let fake: string;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const result = (v: unknown) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: v, total_cost_usd: 0.012 });

const build = () => buildApp({ port: PORT, dataDir: path.join(dir, 'data'), secrets: new MemorySecrets(), webDist: path.join(dir, 'none'), launchd: false, bridgeBin: fake });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-slack-'));
  // Stands in for headless claude: logs its folder, arguments and prompt, then answers from a file.
  fake = path.join(dir, 'fake-claude');
  // The "what did I write" run answers from mine-answer, so the two runs of a refresh don't collide.
  writeFileSync(
    fake,
    `#!/bin/sh\npwd > "${dir}/cwd"\nprintf "%s\\n" "$@" > "${dir}/args"\np=$(cat)\nif printf "%s" "$p" | grep -q "Permalink URL of every result"; then cat "${dir}/mine-answer"; else printf "%s" "$p" > "${dir}/prompt"; cat "${dir}/answer"; fi\n`,
    { mode: 0o755 },
  );
  writeFileSync(path.join(dir, 'mine-answer'), result({ permalinks: [] }));
  built = await build();
});

afterEach(async () => {
  await built.app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Claude bridge', () => {
  it('locks the run down', () => {
    const args = bridgeArgs({ prompt: 'p', schema: { type: 'object' }, allowedTools: ['mcp__a__read'], blockedTools: ['mcp__a__send'], model: 'haiku' });
    expect(args).toEqual(expect.arrayContaining(['-p', '--permission-mode', 'dontAsk', '--no-session-persistence', '--model', 'haiku']));
    expect(args[args.indexOf('--disallowedTools') + 1]).toContain('Bash');
    expect(args[args.indexOf('--disallowedTools') + 1]).toContain('mcp__a__send');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__a__read');
  });

  it('reads the answer, and says why when there isn’t one', () => {
    expect(parseBridgeOutput(result({ a: 1 }))).toEqual({ value: { a: 1 }, costUsd: 0.012 });
    expect(() => parseBridgeOutput('oops')).toThrow(/no JSON/);
    expect(() => parseBridgeOutput(JSON.stringify({ type: 'result', is_error: true, subtype: 'error_max_turns', result: 'too long' }))).toThrow(/too long/);
    expect(() => parseBridgeOutput(JSON.stringify({ type: 'result', is_error: false, permission_denials: [{ tool_name: 'mcp__x' }] }))).toThrow(/denied: mcp__x/);
  });
});

describe('Slack', () => {
  it('tests the connector and keeps your user id', async () => {
    writeFileSync(path.join(dir, 'answer'), result({ toolAvailable: true, userId: 'U42', displayName: 'Caleb' }));
    const r = (await call('POST', '/api/slack/test')).json();
    expect(r.ok).toBe(true);
    expect(r.message).toContain('signed in as Caleb');
    expect((await call('GET', '/api/settings')).json().slack.userId).toBe('U42');
    // Read tools only; writes hidden; run in the data folder, out of any repo.
    const args = readFileSync(path.join(dir, 'args'), 'utf8');
    expect(args).toContain('mcp__claude_ai_Slack__slack_read_user_profile');
    expect(args).toContain('mcp__claude_ai_Slack__slack_send_message');
    expect(readFileSync(path.join(dir, 'cwd'), 'utf8').trim()).toMatch(/data$/);

    writeFileSync(path.join(dir, 'answer'), result({ toolAvailable: false }));
    expect((await call('POST', '/api/slack/test')).json()).toMatchObject({ ok: false, message: expect.stringContaining('Connectors') });
  });

  it('reads mentions and DMs, lights the tab, and keeps them through a restart', async () => {
    const ts = '1765100000.000100';
    writeFileSync(
      path.join(dir, 'answer'),
      result({
        items: [
          { kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'Got a minute?', ts, permalink: `https://sd.slack.com/archives/D1/p${ts.replace('.', '')}` },
          { kind: 'saved', channelId: 'C1', channelName: '#eng', author: 'Pat', text: 'Read later', ts, permalink: `https://sd.slack.com/archives/C1/p1765000000000100` },
          { kind: 'dm', channelId: 'D2', channelName: 'Lee', author: 'Lee', text: 'Answered', ts, permalink: `https://sd.slack.com/archives/D2/p${ts.replace('.', '')}` },
        ],
      }),
    );
    writeFileSync(path.join(dir, 'mine-answer'), result({ permalinks: ['https://sd.slack.com/archives/D2/p1765100500000000'] }));
    const s = (await call('POST', '/api/slack/refresh')).json();
    expect(s.items.map((i: { id: string; handled: string | null }) => [i.id, i.handled])).toEqual([
      [`dm:D1:${ts}`, null],
      [`dm:D2:${ts}`, 'replied'],
      ['saved:C1:1765000000.000100', null],
    ]);
    // Both runs' cost.
    expect(s.detail).toMatch(/^haiku · .*\$0\.024$/);
    expect(s.error).toBeNull();
    expect(readFileSync(path.join(dir, 'prompt'), 'utf8')).toContain('kind "mention"');
    expect(built.lights.signal('slack').green.map((g) => g.key)).toEqual([`slack:dm:D1:${ts}`]);

    // Done folds it away and puts out the light; Not done brings it back.
    const done = (await call('POST', `/api/slack/items/${encodeURIComponent(`dm:D1:${ts}`)}/done`, { done: true })).json();
    expect(done.items[0].handled).toBe('done');
    expect(built.lights.signal('slack').green).toEqual([]);
    expect((await call('POST', '/api/slack/items/nope/done', { done: true })).statusCode).toBe(404);

    // A failed read keeps the last list.
    writeFileSync(path.join(dir, 'answer'), 'not json');
    const failed = (await call('POST', '/api/slack/refresh')).json();
    expect(failed.items).toHaveLength(3);
    expect(failed.error).toMatch(/no JSON/);

    await built.app.close();
    built = await build();
    const after = (await call('GET', '/api/slack')).json();
    expect(after.items).toHaveLength(3);
    expect(after.items[0].handled).toBe('done');
    // Still works after a restart.
    expect((await call('POST', `/api/slack/items/${encodeURIComponent(`dm:D1:${ts}`)}/done`, { done: false })).json().items[0].handled).toBeNull();
  });
});
