import { describe, expect, it } from 'vitest';
import type { PullRequest, Session, WorktreeInfo } from '../agents.ts';
import { auditCleanup, sessionDone, type CleanupInput } from '../cleanup.ts';

const NOW = new Date('2026-12-17T12:00:00Z');
const repo = { id: 'cube2', name: 'cube2', path: '/code/cube2', worktreeRoot: '' };
const agent = (id: string, extra: Partial<Session> = {}): Session =>
  ({ id, kind: 'agent', status: 'ready', inPlace: false, parked: false, terminal: false, activity: null, activityAt: null, ticket: null, itemId: null, pr: null, title: id, branch: `cfish/${id}`, worktree: `/code/cube2-worktrees/${id}`, repoId: 'cube2', updatedAt: '2026-12-16T00:00:00Z', ...extra }) as Session;
const tree = (leaf: string, extra: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
  repoId: 'cube2', path: `/code/cube2-worktrees/${leaf}`, branch: `cfish/${leaf}`, head: 'abc', main: false, prunable: false, locked: false, changes: 0, ahead: 1, behind: 0, merged: null, sparse: false, sessionId: null, ...extra,
});
const main = tree('', { path: '/code/cube2', branch: 'main', main: true });
const pr = (state: 'OPEN' | 'MERGED' | 'CLOSED', number = 5) => ({ number, url: '', title: '', state, draft: false, checkedAt: '' }) as PullRequest;

function audit(sessions: Session[], worktrees: WorktreeInfo[], extra: Partial<CleanupInput> = {}) {
  return auditCleanup({ sessions, repos: [repo], worktrees: [{ repoId: 'cube2', error: null, worktrees: [main, ...worktrees] }], ticket: () => undefined, item: () => undefined, inUse: [], now: NOW, ...extra });
}

describe('when a session’s work is over', () => {
  it('is sure of a merged PR, a done ticket or work item, or a merged branch, unless a PR is still open', () => {
    expect(sessionDone({ pr: pr('MERGED'), ticket: null, itemId: null }, {})).toEqual({ why: 'PR #5 is merged', sure: true });
    expect(sessionDone({ pr: null, ticket: 'S-1', itemId: null }, { ticket: { status: 'Done', category: 'done' } })).toEqual({ why: 'its ticket is Done', sure: true });
    expect(sessionDone({ pr: pr('OPEN'), ticket: 'S-1', itemId: null }, { ticket: { status: 'Done', category: 'done' } })?.sure).toBe(false);
    expect(sessionDone({ pr: null, ticket: null, itemId: 'w' }, { item: { kind: 'task', status: 'done' } })?.why).toBe('its work item is done');
    expect(sessionDone({ pr: null, ticket: null, itemId: null }, { worktree: { merged: 'remote-gone', changes: 0 } })?.sure).toBe(true);
    expect(sessionDone({ pr: null, ticket: null, itemId: null }, { worktree: { merged: 'in-base', changes: 2 } })).toBeNull();
  });

  it('only suspects a closed PR or a ticket in QA', () => {
    expect(sessionDone({ pr: pr('CLOSED'), ticket: null, itemId: null }, {})).toEqual({ why: 'PR #5 was closed without merging', sure: false });
    expect(sessionDone({ pr: null, ticket: 'S-1', itemId: null }, { ticket: { status: 'In QA', category: 'indeterminate' } })?.sure).toBe(false);
    expect(sessionDone({ pr: null, ticket: 'S-1', itemId: null }, { ticket: { status: 'Done', category: 'done', missing: true } })).toBeNull();
    expect(sessionDone({ pr: pr('OPEN'), ticket: null, itemId: null }, {})).toBeNull();
  });
});

describe('the clean-up audit', () => {
  it('ticks done agents, and lists what’s blocked or only suspect without ticking it', () => {
    const a = audit(
      [
        agent('merged', { pr: pr('MERGED') }),
        agent('dirty', { pr: pr('MERGED') }),
        agent('closed', { pr: pr('CLOSED') }),
        agent('busy', { pr: pr('MERGED'), terminal: true, activity: 'working' }),
        agent('idle', { pr: pr('MERGED'), terminal: true, activity: 'idle' }),
        agent('open', { pr: pr('OPEN') }),
      ],
      [tree('merged', { sessionId: 'merged' }), tree('dirty', { sessionId: 'dirty', changes: 3 }), tree('closed', { sessionId: 'closed' }), tree('busy', { sessionId: 'busy' }), tree('idle', { sessionId: 'idle' }), tree('open', { sessionId: 'open' })],
    );
    const by = (id: string) => a.entries.find((e) => e.sessionId === id);
    expect(by('merged')).toMatchObject({ action: 'finish', suggested: true, blocked: null, why: 'PR #5 is merged' });
    expect(by('dirty')).toMatchObject({ suggested: false, blocked: '3 uncommitted changes' });
    expect(by('closed')).toMatchObject({ suggested: false, blocked: null });
    expect(by('busy')).toMatchObject({ suggested: false, blocked: 'Claude is working' });
    expect(by('idle')).toMatchObject({ suggested: true, does: expect.stringMatching(/^Closes Claude/) });
    expect(by('open')).toBeUndefined();
  });

  it('forgets failed sessions, ones whose worktree is gone, and parked ones that are done', () => {
    const a = audit(
      [agent('failed', { status: 'failed' }), agent('gone'), agent('pruned'), agent('parked', { parked: true, pr: pr('MERGED') }), agent('parked-open', { parked: true, pr: pr('OPEN') })],
      [tree('pruned', { sessionId: 'pruned', prunable: true })],
    );
    expect(a.entries.filter((e) => e.sessionId).map((e) => [e.sessionId, e.action, e.suggested])).toEqual([
      ['failed', 'forget', true],
      ['gone', 'forget', true],
      ['pruned', 'forget', true],
      ['parked', 'forget', true],
    ]);
    expect(a.entries.find((e) => e.key === 'prune:cube2')).toMatchObject({ why: 'pruned', suggested: true });
  });

  it('judges nothing of a repo whose worktrees couldn’t be read', () => {
    const a = auditCleanup({ sessions: [agent('x')], repos: [repo], worktrees: [{ repoId: 'cube2', error: 'boom', worktrees: [] }], ticket: () => undefined, item: () => undefined, inUse: [], now: NOW });
    expect(a).toEqual({ entries: [], errors: [{ repoId: 'cube2', error: 'boom' }] });
  });

  it('finishes an agent done in a checkout without touching the checkout', () => {
    const a = audit([agent('here', { inPlace: true, worktree: '/code/cube2', ticket: 'S-2' })], [], { ticket: () => ({ status: 'Closed', category: 'done' }) });
    expect(a.entries[0]).toMatchObject({ action: 'finish', suggested: true, title: 'S-2 · here', does: expect.stringContaining('checkout stays') });
  });

  it('lists an agent untouched for two weeks, unticked', () => {
    const a = audit([agent('old', { updatedAt: '2026-11-20T00:00:00Z', pr: pr('OPEN', 9) }), agent('fresh', { updatedAt: '2026-12-10T00:00:00Z' })], [tree('old', { sessionId: 'old' }), tree('fresh', { sessionId: 'fresh' })]);
    expect(a.entries.map((e) => [e.sessionId, e.why, e.suggested])).toEqual([['old', 'untouched for 27 days (PR #9 still open)', false]]);
  });

  it('lists the factory’s orphan worktrees, but not yours elsewhere, the checkout, or a PR review’s', () => {
    const a = audit(
      [],
      [
        tree('done', { merged: 'remote-gone', ahead: 2 }),
        tree('work', { ahead: 2 }),
        tree('dirty', { merged: 'in-base', changes: 1 }),
        tree('locked', { merged: 'in-base', locked: true }),
        tree('review', { merged: 'in-base' }),
        tree('mine', { path: '/code/cube-lane6', merged: 'in-base' }),
      ],
      { inUse: ['/code/cube2-worktrees/review/'] },
    );
    expect(a.entries.map((e) => [e.title, e.suggested, e.blocked])).toEqual([
      ['done', true, null],
      ['work', false, null],
      ['dirty', false, '1 uncommitted change'],
      ['locked', false, 'it’s locked'],
    ]);
    expect(a.entries[0]).toMatchObject({ why: 'no session works here; its remote branch was deleted', does: 'Removes the worktree and its branch.' });
    expect(a.entries[1]).toMatchObject({ why: 'no session works here; 2 commits not merged', does: expect.stringContaining('branch stays') });
  });
});
