import { describe, expect, it } from 'vitest';
import { hashOf } from '../hash.ts';

describe('hashOf', () => {
  it('is the same every time for a string, and varies across strings', () => {
    expect(hashOf('abc')).toBe(hashOf('abc'));
    expect(hashOf('a')).not.toBe(hashOf('b'));
  });
});
