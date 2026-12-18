import { describe, expect, it } from 'vitest';
import { envCleanup, type EnvCleanupAgent, type EnvCleanupInput } from '../envCleanup.ts';

const agent = (o: Partial<EnvCleanupAgent['session']> = {}, rest: Partial<Omit<EnvCleanupAgent, 'session'>> = {}): EnvCleanupAgent => ({
  session: { id: 's', title: 'Tidy', ticket: 'SNAP-1', status: 'ready', terminal: false, activity: null, activityNote: null, pr: null, branch: 'cfish/snap-1', ...o },
  done: null,
  uncommitted: [],
  ahead: 0,
  unpushed: 0,
  ...rest,
});
const env = (o: Partial<EnvCleanupInput> = {}): EnvCleanupInput => ({ name: 'cube2', kind: 'worktree', changes: 0, server: null, serverStarting: false, testsRunning: false, agents: [], ...o });

describe('cleaning up one environment', () => {
  it('has nothing to do in an idle checkout, and leaves its changes alone', () => {
    expect(envCleanup(env({ kind: 'checkout', changes: 2 }))).toEqual({ does: [], stops: [], asks: ['cube2 has 2 changed files: they stay as they are (see Lingering).'] });
  });

  it('is stopped while Claude works or waits on you, or a worktree has uncommitted work', () => {
    expect(envCleanup(env({ agents: [agent({ terminal: true, activity: 'working' })] })).stops).toEqual(['SNAP-1’s Claude is working. Let it finish its turn, or stop it.']);
    expect(envCleanup(env({ agents: [agent({ terminal: true, activity: 'needs-you', activityNote: 'Claude needs your permission to use Bash' })] })).stops[0]).toMatch(/waiting on you \(Claude needs your permission/);
    expect(envCleanup(env({ agents: [agent({}, { uncommitted: ['a.cs'] })] })).stops[0]).toMatch(/1 uncommitted change \(a.cs\)/);
    expect(envCleanup(env({ agents: [agent({}, { uncommitted: null })] })).stops[0]).toMatch(/couldn’t be read/);
  });

  it('asks first for an open Claude, unfinished or unpushed work, and a running server or tests', () => {
    const c = envCleanup(env({ server: { by: 'rider' }, testsRunning: true, agents: [agent({ terminal: true, activity: 'idle', pr: { number: 4, url: '', title: '', state: 'OPEN', draft: false, checkedAt: '' } }, { ahead: 2, unpushed: 1 })] }));
    expect(c.stops).toEqual([]);
    expect(c.asks).toEqual([
      'Its tests are running.',
      'Its server is running (started in Rider).',
      'SNAP-1’s Claude is open: its last turn may have asked you something. It’s closed (the conversation is saved).',
      'SNAP-1’s pull request #4 is still open.',
      'SNAP-1’s branch has 1 commit not pushed (the branch is kept).',
    ]);
    expect(c.does).toHaveLength(3);
    expect(envCleanup(env({ agents: [agent({}, { ahead: 1, unpushed: 'never' })] })).asks).toEqual(['SNAP-1’s work isn’t done: 1 commit not merged (its branch is kept).', 'SNAP-1’s branch cfish/snap-1 was never pushed: its commits are only here (the branch is kept).']);
  });

  it('goes ahead quietly with a merged worktree, and in a checkout forgets a done agent or parks one that isn’t', () => {
    expect(envCleanup(env({ agents: [agent()] }))).toMatchObject({ stops: [], asks: [] });
    const merged = envCleanup(env({ kind: 'checkout', agents: [agent({}, { done: { why: 'PR #3 is merged', sure: true } })] }));
    expect(merged.does[0]).toMatch(/finished \(PR #3 is merged\)/);
    const busy = envCleanup(env({ kind: 'checkout', agents: [agent({}, { ahead: 1, unpushed: 0 })] }));
    expect(busy.does[0]).toMatch(/leaves cube2: it’s parked/);
  });
});
