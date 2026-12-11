import { describe, expect, it } from 'vitest';
import { artifactRecord, jiraKeyOf, markdownTitle, parseArtifact, publishedArtifact, siteOf, titleFromUrl } from '../artifacts.ts';

describe('artifact records', () => {
  it('reads a title, a link and what it is', () => {
    expect(parseArtifact('artifacts/veg.md', '---\ntitle: Short vegetable list\nurl: https://claude.ai/artifact/abc\n---\n\nSix vegetables.\n')).toEqual({
      file: 'artifacts/veg.md',
      title: 'Short vegetable list',
      url: 'https://claude.ai/artifact/abc',
      about: 'Six vegetables.',
      at: null,
    });
  });

  it('names one after its file, and drops a link that isn’t a web link', () => {
    expect(parseArtifact('artifacts/meal-plan_v2.md', '---\nurl: javascript:alert(1)\n---\n')).toMatchObject({ title: 'meal plan v2', url: null, about: '' });
    expect(parseArtifact('artifacts/x.md', 'just text')).toMatchObject({ title: 'x', url: null, about: 'just text' });
    expect(parseArtifact('artifacts/x.md', '---\n: : bad\n---\nbody')).toMatchObject({ title: 'x', about: 'body' });
  });
});

describe('recording a published artifact', () => {
  const answer = [{ type: 'text', text: JSON.stringify({ slug: 's', title: 'Simple fruits', url: 'https://claude.ai/artifact/Hum' }) }, { type: 'text', text: 'Once this session…' }];

  it('reads the title and link from a publish tool’s answer, and nothing else', () => {
    expect(publishedArtifact('mcp__claude-artifacts__publish_files', answer)).toEqual({ title: 'Simple fruits', url: 'https://claude.ai/artifact/Hum' });
    expect(publishedArtifact('mcp__claude-artifacts__edit_version', { content: answer })).toEqual({ title: 'Simple fruits', url: 'https://claude.ai/artifact/Hum' });
    expect(publishedArtifact('mcp__claude-artifacts__read_artifact', answer)).toBeNull();
    expect(publishedArtifact('mcp__other__publish_files', answer)).toBeNull();
    expect(publishedArtifact('mcp__claude-artifacts__publish_files', [{ type: 'text', text: 'conflict: base_version is stale' }])).toBeNull();
    expect(publishedArtifact('mcp__claude-artifacts__publish_files', [{ type: 'text', text: JSON.stringify({ url: 'https://evil.example/x' }) }])).toBeNull();
  });

  it('writes a new record, retitles one at the same link keeping its line, and leaves one that’s current', () => {
    const found = { title: 'Simple fruits', url: 'https://claude.ai/artifact/Hum' };
    const made = artifactRecord([{ file: 'artifacts/Simple-fruits.md', text: '---\ntitle: Other\nurl: https://claude.ai/artifact/zzz\n---\n' }], found)!;
    expect(made.file).toBe('artifacts/Simple-fruits-2.md');
    expect(parseArtifact(made.file, made.text)).toMatchObject(found);
    const old = { file: 'artifacts/fruit.md', text: '---\ntitle: Fruit\nurl: https://claude.ai/artifact/Hum\n---\nSix fruits.\n' };
    const re = artifactRecord([old], found)!;
    expect(re.file).toBe('artifacts/fruit.md');
    expect(parseArtifact(re.file, re.text)).toEqual({ file: 'artifacts/fruit.md', ...found, about: 'Six fruits.', at: null });
    expect(artifactRecord([{ file: re.file, text: re.text }], found)).toBeNull();
  });
});

describe('what Exploration shows', () => {
  it('names a link’s site and a markdown file’s first heading', () => {
    expect(siteOf('https://www.example.com/a/b')).toBe('example.com');
    expect(siteOf('nope')).toBe('');
    expect(markdownTitle('---\ntitle: x\n---\n\nIntro\n## Shopping list ##\n# Later')).toBe('Shopping list');
    expect(markdownTitle('no heading here')).toBeNull();
  });
});

describe('naming a link nobody named', () => {
  it('reads a record titled only with its site by the name in its address', () => {
    const text = '---\ntitle: seconddinner.atlassian.net\nurl: https://seconddinner.atlassian.net/wiki/spaces/SNAP/pages/3315597327/The+Facade+Initiative\n---\n';
    expect(parseArtifact('artifacts/seconddinner.atlassian.net.md', text).title).toBe('The Facade Initiative');
    expect(parseArtifact('artifacts/x.md', '---\ntitle: claude.ai\nurl: https://claude.ai/artifact/PFfPADdfzQev\n---\n').title).toBe('claude.ai');
  });

  it('names a Jira ticket’s link by its key, even one recorded as “jira”', () => {
    const url = 'https://seconddinner.atlassian.net/jira/browse/SNAP-66358';
    expect(jiraKeyOf(url)).toBe('SNAP-66358');
    expect(jiraKeyOf('https://x.atlassian.net/jira/software/projects/SNAP/boards/1?selectedIssue=SNAP-7')).toBe('SNAP-7');
    expect(jiraKeyOf('https://example.com/covid-19-report')).toBeNull();
    expect(titleFromUrl(url)).toBe('SNAP-66358');
    expect(parseArtifact('artifacts/jira.md', `---\ntitle: jira\nurl: ${url}\n---\n`).title).toBe('SNAP-66358');
    expect(parseArtifact('artifacts/x.md', `---\ntitle: Budget ticket\nurl: ${url}\n---\n`).title).toBe('Budget ticket');
  });

  it('takes the words at the end of its address, else its site', () => {
    expect(titleFromUrl('https://seconddinner.atlassian.net/wiki/spaces/SNAP/pages/3315597327/The+Facade+Initiative')).toBe('The Facade Initiative');
    expect(titleFromUrl('https://blog.example.com/2026/12/my-great-post.html')).toBe('my great post');
    expect(titleFromUrl('https://www.notion.so/Kitchen%20budget-1a2b3c')).toBe('Kitchen budget 1a2b3c');
    expect(titleFromUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit')).toBe('docs.google.com');
    expect(titleFromUrl('https://claude.ai/artifact/PFfPADdfzQevNq7FXUyEwi')).toBe('claude.ai');
    expect(titleFromUrl('https://seconddinner.atlassian.net/browse/SNAP-12')).toBe('SNAP-12');
  });
});
