import { describe, expect, it } from 'vitest';
import { hashOf, lookOf, PATTERNS } from '../look.ts';

describe('lookOf', () => {
  it('is the same every time for an id, and varies across ids', () => {
    expect(lookOf('abc')).toEqual(lookOf('abc'));
    expect(hashOf('a')).not.toBe(hashOf('b'));
    const looks = new Set(Array.from({ length: 200 }, (_, n) => JSON.stringify(lookOf(`id-${n}`))));
    expect(looks.size).toBeGreaterThan(50);
    const patterns = new Set(Array.from({ length: 200 }, (_, n) => lookOf(`id-${n}`).pattern));
    expect(patterns.size).toBe(PATTERNS.length);
  });
});
