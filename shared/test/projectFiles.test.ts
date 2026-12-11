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
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  doneAt: null,
  titleSource: null,
  order: 2,
};

describe('project files', () => {
  it('writes an item and reads it back the same', () => {
    const links = [parseLink({ jira: 'SNAP-12' })!, parseLink({ session: 's-1' })!, parseLink({ url: 'https://example.com/doc', label: 'Doc' })!];
    const text = writeFile({ ...base, links });
    expect(text.startsWith('---\nid: abc-1\n')).toBe(true);
    expect(text).toContain('\n# Notes\n');
    const back = parseFile(text);
    expect(back.id).toBe('abc-1');
    expect(back.title).toBe(base.title);
    expect(back.fields).toMatchObject({ notes: base.notes, importance: 3, pinnedFirst: true, order: 2, createdAt: base.createdAt });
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

  it('ignores the fields it no longer keeps: a stage, a target date, keep-open', () => {
    const f = parseFile('---\ntitle: Old\nstage: execution\ndue: 2026-12-20\nkeep-open: true\n---\n');
    expect(Object.keys(f.fields)).not.toContain('due');
    expect(writeFile({ ...base, ...f.fields, id: 'x', title: 'Old', createdAt: base.createdAt, updatedAt: base.updatedAt, order: 0 })).not.toMatch(/stage|due|keep-open/);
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

  it('works out a thread’s stage from what it has', () => {
    const e = { links: [], notes: '', files: [] as string[] };
    expect(lifecycleOf(e)).toBe('concept');
    expect(lifecycleOf({ ...e, files: ['plan.md'] })).toBe('exploration');
    expect(lifecycleOf({ ...e, notes: 'hm' })).toBe('exploration');
    expect(lifecycleOf({ ...e, links: [parseLink('SNAP-1')!] })).toBe('execution');
  });

  it('calls an initiative a parent until it has work of its own', () => {
    const e = { links: [], notes: '', files: [] as string[] };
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
