import { describe, expect, it } from 'vitest';
import { sessionPrompt, type Repo } from '../agents.ts';
import { adfToText } from '../jira.ts';

describe('Jira text', () => {
  it('turns Atlassian Document Format into plain text', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Steps' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Ask ' }, { type: 'mention', attrs: { text: '@Pat' } }, { type: 'hardBreak' }, { type: 'text', text: 'then go' }] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }, { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'x = 1' }] },
        { type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://x.io' } }] },
      ],
    };
    expect(adfToText(doc)).toBe('Steps\nAsk @Pat\nthen go\n1. one\n2. two\n```\nx = 1\n```\nhttps://x.io');
    expect(adfToText(null)).toBe('');
  });
});

describe('an agent’s first prompt', () => {
  const repo = { name: 'cube', base: 'main' } as Repo;
  const base = { title: 'Fix login', notes: '', repo, branch: 't/fix', worktree: '/w', dirs: [] };
  it('includes what Jira says, and says how to read each kind of link', () => {
    const p = sessionPrompt({
      ...base,
      tickets: [
        { key: 'SNAP-1', summary: 'Login', url: 'https://x/browse/SNAP-1' },
        { key: 'SNAP-2', summary: 'Other' },
      ],
      details: [{ key: 'SNAP-1', summary: 'Login fails', status: 'In Progress', issueType: 'Bug', url: null, description: 'It fails\non Android', comments: [{ author: 'Pat', created: '2026-12-09', text: 'Still broken' }] }],
      links: [
        { label: 'Pat in #eng', url: 'https://sd.enterprise.slack.com/archives/C1/p1765000000000100' },
        { label: 'Spec', url: 'https://sd.atlassian.net/wiki/spaces/X/pages/1' },
        { label: 'PR #7', url: 'https://github.com/o/r/pull/7' },
        { label: 'Doc', url: 'https://example.com' },
      ],
    });
    expect(p).toContain('- SNAP-1: Login fails [Bug, In Progress] (https://x/browse/SNAP-1)\n  Description:\n    It fails\n    on Android\n  Newest comments:\n    Pat, 2026-12-09:\n      Still broken');
    expect(p).toContain('Read the ones without a description here');
    expect(p).toContain('Slack threads this came from (read each whole thread with the Slack tools, slack_read_thread, before planning):\n- Pat in #eng');
    expect(p).toContain('Confluence pages (read them with the Atlassian tools):\n- Spec');
    expect(p).toContain('Pull requests (read them with `gh pr view <url>` and `gh pr diff <url>`):\n- PR #7');
    expect(p).toContain('Links:\n- Doc: https://example.com');
  });

  it('says nothing extra when there’s nothing to read', () => {
    const p = sessionPrompt({ ...base, tickets: [], links: [] });
    expect(p).not.toContain('Jira tickets');
    expect(p).not.toContain('Slack');
  });

  it('waits for go, unless it’s a work item: then it runs unattended, landing itself where its factory says to', () => {
    expect(sessionPrompt({ ...base, tickets: [], links: [] })).toContain('wait for me to say go');
    const plain = sessionPrompt({ ...base, tickets: [], links: [], unattended: true });
    expect(plain).toContain('runs unattended');
    expect(plain).not.toContain('wait for me to say go');
    expect(plain).not.toContain('finish_work');
    expect(plain).toContain('Commit on this branch as you go');
    const lands = sessionPrompt({ ...base, repo: { ...repo, path: '/code/wb', land: true, test: 'npm test' } as Repo, tickets: [], links: [], unattended: true });
    expect(lands).toContain('Run the tests: `npm test`');
    expect(lands).toContain('git push origin HEAD:main');
    expect(lands).toContain('finish_work');
    expect(lands).toContain('/code/wb is where I and my other chats work');
  });
});
