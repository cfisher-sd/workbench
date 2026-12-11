import { describe, expect, it } from 'vitest';
import { parseArtifact } from '../artifacts.ts';

describe('artifact records', () => {
  it('reads a title, a link and what it is', () => {
    expect(parseArtifact('artifacts/veg.md', '---\ntitle: Short vegetable list\nurl: https://claude.ai/artifact/abc\n---\n\nSix vegetables.\n')).toEqual({
      file: 'artifacts/veg.md',
      title: 'Short vegetable list',
      url: 'https://claude.ai/artifact/abc',
      about: 'Six vegetables.',
    });
  });

  it('names one after its file, and drops a link that isn’t a web link', () => {
    expect(parseArtifact('artifacts/meal-plan_v2.md', '---\nurl: javascript:alert(1)\n---\n')).toMatchObject({ title: 'meal plan v2', url: null, about: '' });
    expect(parseArtifact('artifacts/x.md', 'just text')).toMatchObject({ title: 'x', url: null, about: 'just text' });
    expect(parseArtifact('artifacts/x.md', '---\n: : bad\n---\nbody')).toMatchObject({ title: 'x', about: 'body' });
  });
});
