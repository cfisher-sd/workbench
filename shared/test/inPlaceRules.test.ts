import { describe, expect, it } from 'vitest';
import { inPlaceRules } from '../agents.ts';

describe('inPlaceRules', () => {
  const repo = { name: 'cube2', path: '/src/cube2', unityProject: '/src/cube2/CubeUnity' };

  it('keeps the agent on its branch in the checkout, and points a moved agent at it', () => {
    const rules = inPlaceRules(repo, 'me/fix');
    expect(rules).toContain('working directly in my cube2 checkout at /src/cube2, on branch me/fix');
    expect(rules).toContain("Don't switch branches, stash, reset, or clean here");
    expect(rules).toContain("worktree of your own, it's gone");
    expect(rules).toContain('Use paths under /src/cube2 from now on.');
  });

  it('says how to check work in the Unity Editor only when there is a Unity project', () => {
    expect(inPlaceRules(repo, 'me/fix')).toContain('unity command --project-path /src/cube2/CubeUnity editor status');
    expect(inPlaceRules({ ...repo, unityProject: '' }, 'me/fix')).not.toContain('unity command');
  });
});
