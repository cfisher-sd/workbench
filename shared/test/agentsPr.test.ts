import { describe, expect, it } from 'vitest';
import { isMerged, normalizePr, prDraft, prRequest } from '../agents.ts';

describe('pull requests', () => {
  it('reads gh’s answer, and refuses anything that isn’t a pull request', () => {
    expect(normalizePr({ number: 3, url: 'https://github.com/o/r/pull/3', title: 'T', state: 'OPEN', isDraft: true }, 'now')).toEqual({ number: 3, url: 'https://github.com/o/r/pull/3', title: 'T', state: 'OPEN', draft: true, checkedAt: 'now' });
    expect(normalizePr({ number: 3, url: 'javascript:alert(1)', state: 'OPEN' }, 'now')).toBeNull();
    expect(normalizePr({ number: 3, url: 'https://x', state: 'WEIRD' }, 'now')).toBeNull();
    expect(normalizePr(null, 'now')).toBeNull();
  });

  it('drafts a title and description from the ticket and commits, oldest first', () => {
    const d = prDraft({ title: 'Fix prices', ticket: 'SNAP-4', ticketUrl: 'https://x.atlassian.net/browse/SNAP-4', commits: [{ sha: '2', subject: 'Second', at: '' }, { sha: '1', subject: 'First', at: '' }] });
    expect(d.title).toBe('SNAP-4: Fix prices');
    expect(d.body).toBe('Jira: [SNAP-4](https://x.atlassian.net/browse/SNAP-4)\n\n## Changes\n\n- First\n- Second');
    expect(prDraft({ title: 'snap-4 fix', ticket: 'SNAP-4', ticketUrl: null, commits: [] }).title).toBe('snap-4 fix');
  });

  it('asks Claude to open it as a draft against the base', () => {
    const text = prRequest({ branch: 'cfish/x', ticket: 'SNAP-4' }, 'main');
    expect(text).toContain('git push -u origin cfish/x');
    expect(text).toContain('against main with gh pr create --draft');
    expect(text).toContain('start the title with SNAP-4');
    expect(text).not.toContain('\n');
  });

  it('counts as merged once its PR is, or nothing is left that the base lacks', () => {
    expect(isMerged({ pr: null }, null)).toBe(false);
    expect(isMerged({ pr: null }, { ahead: 0, uncommitted: 0 })).toBe(true);
    expect(isMerged({ pr: null }, { ahead: 0, uncommitted: 2 })).toBe(false);
    expect(isMerged({ pr: { number: 1, url: 'https://x', title: '', state: 'MERGED', draft: false, checkedAt: '' } }, { ahead: 3, uncommitted: 0 })).toBe(true);
  });
});

describe('chats', () => {
  it('starts in the chat folder, else beside the first repo', async () => {
    const { defaultChatFolder } = await import('../agents.ts');
    expect(defaultChatFolder({ chatFolder: '/c', repos: [] })).toBe('/c');
    expect(defaultChatFolder({ chatFolder: '', repos: [{ path: '/Users/me/dev/cube2' } as never] })).toBe('/Users/me/dev');
    expect(defaultChatFolder({ chatFolder: '', repos: [] })).toBeNull();
  });

  it('titles and prompts a chat', async () => {
    const { chatPrompt, chatTitle } = await import('../agents.ts');
    expect(chatTitle('', 'Why is login slow?\nDetails', null)).toBe('Why is login slow?');
    expect(chatTitle('', '', null)).toBe('Chat');
    expect(chatTitle('  Mine ', 'q', { title: 'X' })).toBe('Mine');
    const p = chatPrompt({ question: '', folder: '/dev', context: null });
    expect(p).toContain('don’t change, commit or push anything unless I ask');
    expect(p).toContain('wait for my question');
  });
});
