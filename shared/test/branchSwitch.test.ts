import { describe, expect, it } from 'vitest';
import { agentLine, agentOnSwitch, leftNote, nextSwitch, serverLine, serverOnSwitch, staleCode, switchNotice, worthAsking, type BranchSwitch } from '../branchSwitch.ts';

const agent = { stays: false, branch: 'cfish/cube-123-foo', to: 'main', claudeOpen: true, activity: null };

describe('agentOnSwitch', () => {
  it('leaves an agent alone on a checkout that keeps its branch, or when you switched onto its branch', () => {
    expect(agentOnSwitch({ ...agent, stays: true })).toBe('none');
    expect(agentOnSwitch({ ...agent, to: 'cfish/cube-123-foo' })).toBe('none');
  });

  it('releases one whose Claude is closed, closes and releases an idle one, and only warns about a busy one', () => {
    expect(agentOnSwitch({ ...agent, claudeOpen: false, activity: 'working' })).toBe('release');
    expect(agentOnSwitch({ ...agent, activity: 'idle' })).toBe('close-and-release');
    // Resumed and waiting at its prompt.
    expect(agentOnSwitch({ ...agent, activity: null })).toBe('close-and-release');
    expect(agentOnSwitch({ ...agent, activity: 'working' })).toBe('warn');
    expect(agentOnSwitch({ ...agent, activity: 'needs-you' })).toBe('warn');
  });
});

describe('the server on a switch', () => {
  it('asks only when one runs code other than what is checked out now', () => {
    expect(serverOnSwitch(null, null, 'a', 'b')).toBeNull();
    expect(serverOnSwitch({ by: 'workbench' }, null, 'a', 'b')).toEqual({ by: 'workbench', answer: null });
    expect(serverOnSwitch({ by: 'rider' }, 'a', 'a', 'b')).toEqual({ by: 'rider', answer: null });
    // Left running b's code, then switched onto b: nothing to ask.
    expect(serverOnSwitch({ by: 'workbench' }, 'b', 'a', 'b')).toBeNull();
  });

  it('is stale while the checkout is off the branch it was started on', () => {
    expect(staleCode('a', 'b')).toBe('a');
    expect(staleCode('a', 'a')).toBeNull();
    expect(staleCode(null, 'a')).toBeNull();
  });

  it('says what it does, and to restart one from Rider there', () => {
    expect(serverLine({ by: 'workbench', answer: null }, 'foo', 'main')).toBe('Server: still running foo’s code.');
    expect(serverLine({ by: 'rider', answer: null }, 'foo', 'main')).toMatch(/started in Rider: restart it in Rider/);
    expect(serverLine({ by: 'workbench', answer: 'restart' }, 'foo', 'main')).toBe('Server: restarting on main.');
    expect(serverLine({ by: 'workbench', answer: 'leave' }, 'foo', 'main')).toBe('Server: left running foo’s code.');
  });
});

describe('the prompt', () => {
  it('is cleared by switching back, and spans every switch made before it is answered', () => {
    expect(nextSwitch(null, 'foo', 'main')).toEqual({ from: 'foo', to: 'main' });
    expect(nextSwitch({ from: 'foo' }, 'main', 'foo')).toBeNull();
    expect(nextSwitch({ from: 'foo' }, 'main', 'bar')).toEqual({ from: 'foo', to: 'bar' });
  });

  it('notes what came along on the agent it released', () => {
    expect(leftNote('cube2', 'main', [])).toBe('Left cube2: you switched it to main.');
    expect(leftNote('cube2', 'main', ['a.cs'])).toBe('Left cube2: you switched it to main. 1 uncommitted file came along with the switch (a.cs); they’re in cube2’s lingering changes.');
    expect(leftNote('cube2', 'main', ['1', '2', '3', '4', '5', '6', '7'])).toContain('(1, 2, 3, 4, 5, and 2 more)');
  });

  it('says what happened to the agent, and makes a notification of it all', () => {
    const a = { sessionId: 's', name: 'CUBE-123', outcome: 'closed-and-released' as const, files: [] };
    expect(agentLine(a, 'cube2')).toBe('CUBE-123’s agent: was idle, so it’s parked (conversation saved).');
    expect(agentLine({ ...a, outcome: 'busy', files: ['x'] }, 'cube2')).toMatch(/still working in cube2.* 1 uncommitted file came along/);
    const sw: BranchSwitch = { at: '', from: 'cfish/cube-123-foo', to: 'main', server: { by: 'workbench', answer: null }, agent: a, moveBack: null };
    expect(switchNotice('cube2', sw)).toEqual({
      title: 'You switched cube2 from cfish/cube-123-foo to main.',
      body: 'CUBE-123’s agent: was idle, so it’s parked (conversation saved). Server: still running cfish/cube-123-foo’s code.',
    });
  });

  it('shows nothing for a switch with no server or agent involved', () => {
    expect(worthAsking({ server: null, agent: null, moveBack: null })).toBe(false);
    expect(worthAsking({ server: null, agent: null, moveBack: { sessionId: 's', name: 'x' } })).toBe(true);
  });
});
