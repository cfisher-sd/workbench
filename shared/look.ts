// Each initiative's own header: a colour and a pattern picked from its id, so it's random across
// initiatives but the same every time you look.

export const PATTERNS = ['stripes', 'dots', 'grid', 'zigzag', 'checks', 'crosshatch', 'rings', 'waves'] as const;
export type Pattern = (typeof PATTERNS)[number];

/** How many hues it picks among, evenly around the wheel. */
const HUES = 12;

/** FNV-1a: a stable 32-bit number for a string. */
export function hashOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function lookOf(id: string): { hue: number; pattern: Pattern } {
  const h = hashOf(id);
  return { hue: (h % HUES) * (360 / HUES) + 8, pattern: PATTERNS[Math.floor(h / HUES) % PATTERNS.length]! };
}
