import { describe, expect, it } from 'vitest';
import { isServerCode, loadError, span, staleSince, statusTitle } from '../serverStatus.ts';

describe('server status', () => {
  it('counts only the server’s own code, not tests or the page', () => {
    expect(isServerCode('server/src/mcp.ts')).toBe(true);
    expect(isServerCode('shared/queue.ts')).toBe(true);
    expect(isServerCode('shared/test/queue.test.ts')).toBe(false);
    expect(isServerCode('server/test/mcp.test.ts')).toBe(false);
    expect(isServerCode('web/src/App.tsx')).toBe(false);
    expect(isServerCode('README.md')).toBe(false);
  });

  it('is stale when server code changed after it started, naming the newest change', () => {
    const started = 1_000_000;
    expect(staleSince([{ path: 'server/src/app.ts', mtimeMs: started - 1 }], started)).toBeNull();
    expect(staleSince([{ path: 'web/src/App.tsx', mtimeMs: started + 5 }], started)).toBeNull();
    const s = staleSince(
      [
        { path: 'server/src/app.ts', mtimeMs: started + 10 },
        { path: 'shared/items.ts', mtimeMs: started + 20 },
        { path: 'shared/test/items.test.ts', mtimeMs: started + 30 },
      ],
      started,
    );
    expect(s).toEqual({ file: 'shared/items.ts', at: new Date(started + 20).toISOString() });
  });

  it('says how long it’s been up, and why to restart', () => {
    expect([span(5_000), span(12 * 60_000), span(185 * 60_000), span(52 * 3_600_000)]).toEqual(['5s', '12m', '3h 5m', '2d 4h']);
    const now = Date.parse('2026-12-13T12:00:00Z');
    const base = { startedAt: '2026-12-13T10:00:00Z', commit: 'abc1234', commitNow: 'abc1234', stale: null, broken: null };
    expect(statusTitle(base, now)).toBe('Server up 2h 0m, started on abc1234. It runs the code on disk.');
    expect(statusTitle({ ...base, commitNow: 'def5678', stale: { file: 'server/src/mcp.ts', at: '2026-12-13T11:55:00Z' } }, now)).toBe(
      'Server up 2h 0m, started on abc1234. Restart it to run its new code: server/src/mcp.ts changed 5m ago. The checkout is on def5678 now.',
    );
    expect(statusTitle({ ...base, stale: { file: 'server/src/mcp.ts', at: '2026-12-13T11:55:00Z' }, broken: 'server/src/mcp.ts:3: SyntaxError: x' }, now)).toContain('doesn’t load, so a restart would fail: server/src/mcp.ts:3');
  });

  it('says where and why the code didn’t load', () => {
    const out = [
      'node:internal/modules/run_main:111',
      '    triggerUncaughtException(',
      '',
      'file:///Users/me/work%20bench/server/src/mcp.ts:369',
      '',
      'enum X { A }',
      '^^^^^^^^^^^^',
      '',
      'SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript enum is not supported in strip-only mode',
      '    at parseTypeScript (node:internal/modules/typescript:57:40)',
    ].join('\n');
    expect(loadError(out, '/Users/me/work bench')).toBe('server/src/mcp.ts:369: SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript enum is not supported in strip-only mode');
    expect(loadError('something odd\n', '/x')).toBe('something odd');
    expect(loadError('/x/server/src/app.ts:4\nfoo(\n\nReferenceError: foo is not defined\n', '/x')).toBe('server/src/app.ts:4: ReferenceError: foo is not defined');
  });
});
