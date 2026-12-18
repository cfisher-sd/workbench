import { describe, expect, it } from 'vitest';
import { canHold, lifecycleOf, stageOf } from '../items.ts';
import { folderName, nameFits, parseFile, parseLink, uniqueName, writeFile, type FileFields } from '../projectFiles.ts';

const base: FileFields = {
  id: 'abc-1',
  title: 'Checkout: the "fast" path',
  notes: '# Notes\n\nSome thoughts.',
  status: 'open',
  links: [],
  closedBy: null,
  importance: 3,
  pinnedFirst: true,
  reached: 'exploration',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  doneAt: null,
  titleSource: null,
  setup: { tickets: 'jira' },
  order: 2,
};

describe('project files', () => {
  it('keeps a project’s setup in its frontmatter, leaving out the defaults', () => {
    const plain = writeFile(base);
    expect(plain).not.toMatch(/tickets/);
    expect(parseFile(plain).fields.setup).toEqual({ tickets: 'jira' });
    const own = writeFile({ ...base, setup: { tickets: 'none' } });
    expect(own).toContain('tickets: none\n');
    expect(parseFile(own).fields.setup).toEqual({ tickets: 'none' });
  });

  it('keeps a project’s icon, a plain image file name in its folder', () => {
    const text = writeFile({ ...base, setup: { tickets: 'jira', icon: 'icon.png' } });
    expect(text).toMatch(/\nicon: icon.png\n/);
    expect(parseFile(text).fields.setup).toEqual({ tickets: 'jira', icon: 'icon.png' });
    for (const bad of ['../x.png', 'sub/icon.png', '.icon.png', 'icon.txt', 'icon']) {
      expect(parseFile(`---\nid: a\nicon: ${bad}\n---\n`).fields.setup).toEqual({ tickets: 'jira' });
    }
  });


  it('writes an item and reads it back the same', () => {
    const links = [parseLink({ jira: 'SNAP-12' })!, parseLink({ session: 's-1' })!, parseLink({ url: 'https://example.com/doc', label: 'Doc' })!];
    const text = writeFile({ ...base, links });
    expect(text.startsWith('---\nid: abc-1\n')).toBe(true);
    expect(text).toContain('\n# Notes\n');
    const back = parseFile(text);
    expect(back.id).toBe('abc-1');
    expect(back.title).toBe(base.title);
    expect(back.fields).toMatchObject({ notes: base.notes, importance: 3, pinnedFirst: true, reached: 'exploration', order: 2, createdAt: base.createdAt });
    expect(back.fields.links).toEqual(links);
    expect(writeFile({ ...base, links: back.fields.links })).toBe(text);
  });

  it('reads hand-written files: bare links, no frontmatter, broken frontmatter', () => {
    const f = parseFile('---\ntitle: Idea\nlinks:\n  - snap-4\n  - https://example.com\n---\nBody');
    expect(f.id).toBeNull();
    expect(f.fields.links.map((l) => l.type)).toEqual(['jira', 'url']);
    expect(f.fields.notes).toBe('Body');
    expect(parseFile('Just notes').fields.notes).toBe('Just notes');
    expect(parseFile('---\ntitle: [oops\n---\nStill here').fields.notes).toBe('Still here');
  });

  it('keeps how far it’s opened as stage, and ignores a target date and keep-open', () => {
    const f = parseFile('---\ntitle: Old\nstage: execution\ndue: 2026-12-20\nkeep-open: true\n---\n');
    expect(Object.keys(f.fields)).not.toContain('due');
    expect(f.fields.reached).toBe('execution');
    const text = writeFile({ ...base, ...f.fields, id: 'x', title: 'Old', createdAt: base.createdAt, updatedAt: base.updatedAt, order: 0 });
    expect(text).toContain('stage: execution');
    expect(text).not.toMatch(/due|keep-open/);
    expect(parseFile('---\ntitle: Old\nstage: concept\n---\n').fields.reached).toBeNull();
  });

  it('names folders after titles', () => {
    expect(folderName('A/B: c?')).toBe('A-B-c');
    expect(folderName('  Equipping  a small kitchen ')).toBe('Equipping-a-small-kitchen');
    expect(folderName('Swap - rules')).toBe('Swap-rules');
    expect(folderName('TheWheel')).toBe('TheWheel');
    expect(folderName('...')).toBe('Untitled');
    expect(folderName('- -')).toBe('Untitled');
    expect(uniqueName('Shop', new Set(['shop', 'Shop-2']))).toBe('Shop-3');
    expect(nameFits('Shop-2', 'Shop')).toBe(true);
    expect(nameFits('Shop 2', 'Shop')).toBe(false);
    expect(nameFits('Home cooking', 'Home cooking')).toBe(false);
    expect(nameFits('Shopping', 'Shop')).toBe(false);
  });

  it('works out a thread’s stage from how far you opened it and what it has', () => {
    const e = { links: [], files: [] as string[] };
    expect(lifecycleOf(e)).toBe('concept');
    expect(lifecycleOf({ ...e, files: ['plan.md'] })).toBe('exploration');
    expect(lifecycleOf({ ...e, reached: 'exploration' })).toBe('exploration');
    expect(lifecycleOf({ ...e, reached: 'execution' })).toBe('execution');
    expect(lifecycleOf({ ...e, reached: 'exploration', links: [parseLink('SNAP-1')!] })).toBe('execution');
    expect(lifecycleOf({ ...e, links: [parseLink('SNAP-1')!] })).toBe('execution');
  });

  it('calls an initiative a parent until it has work of its own', () => {
    const e = { links: [], files: [] as string[] };
    expect(stageOf({ ...e, kind: 'thread' })).toBe('concept');
    expect(stageOf({ ...e, kind: 'initiative' })).toBe('parent');
    expect(stageOf({ ...e, kind: 'initiative', files: ['plan.md'] })).toBe('exploration');
    expect(stageOf({ ...e, kind: 'initiative', links: [parseLink('SNAP-1')!] })).toBe('execution');
  });

  it('knows what holds what', () => {
    expect(canHold(null, 'project')).toBe(true);
    expect(canHold(null, 'thread')).toBe(false);
    expect(canHold('project', 'initiative')).toBe(true);
    expect(canHold('project', 'thread')).toBe(true);
    expect(canHold('initiative', 'thread')).toBe(true);
    expect(canHold('thread', 'task')).toBe(true);
    expect(canHold('thread', 'thread')).toBe(true);
    expect(canHold(null, 'initiative')).toBe(false);
    expect(canHold('task', 'task')).toBe(false);
  });
});
