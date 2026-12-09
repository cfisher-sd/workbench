import { describe, expect, it } from 'vitest';
import { acknowledge, computeLights, defaultLightPrefs, emptyAcked, emptySignals, lightLevel, MAX_ACKED, normalizeLightPrefs } from '../lights.ts';

describe('lights', () => {
  it('lights green for unseen items and counts the rest', () => {
    const signals = emptySignals();
    signals.tasks = { green: [{ key: 'a', text: 'Pay rent' }, { key: 'b', text: 'Call Sam' }], red: null };
    const lights = computeLights(signals, emptyAcked(), defaultLightPrefs());
    expect(lights.tasks).toEqual({ green: 'Pay rent and 1 more', red: null });
    expect(lightLevel(lights.tasks)).toBe('green');
    expect(lightLevel(lights.calendar)).toBe('off');
  });

  it('puts green out once acknowledged, and lights again for a new item', () => {
    const signals = emptySignals();
    signals.tasks = { green: [{ key: 'a', text: 'Pay rent' }], red: null };
    const acked = emptyAcked();
    acked.tasks = acknowledge(acked.tasks, signals.tasks);
    expect(computeLights(signals, acked, defaultLightPrefs()).tasks.green).toBeNull();
    signals.tasks = { green: [...signals.tasks.green, { key: 'b', text: 'Call Sam' }], red: null };
    expect(computeLights(signals, acked, defaultLightPrefs()).tasks.green).toBe('Call Sam');
  });

  it('red wins over green and is not acknowledged away', () => {
    const signals = emptySignals();
    signals.agents = { green: [{ key: 'x', text: 'Done' }], red: 'A decision is waiting' };
    const acked = emptyAcked();
    acked.agents = acknowledge(acked.agents, signals.agents);
    const lights = computeLights(signals, acked, defaultLightPrefs());
    expect(lights.agents).toEqual({ green: null, red: 'A decision is waiting' });
    expect(lightLevel(lights.agents)).toBe('red');
  });

  it('respects the Settings switches', () => {
    const signals = emptySignals();
    signals.agents = { green: [{ key: 'x', text: 'Done' }], red: 'Failed' };
    const prefs = normalizeLightPrefs({ agents: { green: false, red: false }, nope: { green: false } });
    expect(computeLights(signals, emptyAcked(), prefs).agents).toEqual({ green: null, red: null });
    expect(prefs.calendar).toEqual({ green: true, red: true });
  });

  it('caps acknowledged keys, dropping the oldest', () => {
    const many = Array.from({ length: MAX_ACKED }, (_, i) => `k${i}`);
    const next = acknowledge(many, { green: [{ key: 'new', text: 'New' }], red: null });
    expect(next).toHaveLength(MAX_ACKED);
    expect(next.at(-1)).toBe('new');
    expect(next[0]).toBe('k1');
  });
});
