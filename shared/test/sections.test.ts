import { describe, expect, it } from 'vitest';
import { cleanSectionTitle, joinSections, splitSections } from '../sections.ts';

describe('description sections', () => {
  it('splits on ## headings, the first section unnamed', () => {
    expect(splitSections('')).toEqual([{ title: null, body: '' }]);
    expect(splitSections('Intro\n\n## Goals\n\nShip it\n\n## Risks ##\nNone')).toEqual([
      { title: null, body: 'Intro' },
      { title: 'Goals', body: 'Ship it' },
      { title: 'Risks', body: 'None' },
    ]);
    expect(splitSections('## Only\nx')).toEqual([{ title: null, body: '' }, { title: 'Only', body: 'x' }]);
  });

  it('leaves ### headings and fenced code alone', () => {
    const text = 'A\n### Sub\n```\n## not a heading\n```';
    expect(splitSections(text)).toEqual([{ title: null, body: text }]);
  });

  it('joins them back, round trip', () => {
    const text = 'Intro\n\n## Goals\n\nShip it\n\n## Empty';
    expect(joinSections(splitSections(text))).toBe(text);
    expect(joinSections([{ title: null, body: '' }, { title: 'New', body: '' }])).toBe('## New');
    expect(joinSections([{ title: null, body: 'x' }, { title: '## A\nB', body: 'y' }])).toBe('x\n\n## A B\n\ny');
    expect(cleanSectionTitle('  ## Plan  ')).toBe('Plan');
  });
});
