import { describe, expect, it } from 'vitest';
import { defaultSettings, normalizeSettings } from '../settings.ts';

describe('settings', () => {
  it('fills a missing or broken file with defaults', () => {
    expect(normalizeSettings(undefined)).toEqual(defaultSettings());
    expect(normalizeSettings('garbage')).toEqual(defaultSettings());
  });

  it('keeps valid values and drops unknown keys', () => {
    const s = normalizeSettings({ tabs: { order: ['agents'], hidden: ['slack'] }, extra: 1 });
    expect(s.tabs.order[0]).toBe('agents');
    expect(s.tabs.hidden).toEqual(['slack']);
    expect(s).not.toHaveProperty('extra');
  });
});
