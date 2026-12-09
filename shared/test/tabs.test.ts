import { describe, expect, it } from 'vitest';
import { ALL_TABS, moveTabBy, normalizeHidden, normalizeOrder, visibleTabs } from '../tabs.ts';

describe('tabs', () => {
  it('keeps a saved order, drops unknown and repeated ids, and appends missing tabs', () => {
    expect(normalizeOrder(['agents', 'nope', 'agents', 'todo'])).toEqual(['agents', 'todo', 'calendar', 'slack', 'assistant']);
    expect(normalizeOrder(undefined)).toEqual(ALL_TABS);
  });

  it('keeps only known hidden tabs', () => {
    expect(normalizeHidden(['slack', 'jira', 'slack'])).toEqual(['slack']);
    expect(normalizeHidden('slack')).toEqual([]);
  });

  it('shows the order less the hidden tabs', () => {
    expect(visibleTabs(['agents', 'calendar', 'slack'], ['calendar'])).toEqual(['agents', 'slack']);
  });

  it('moves a tab and clamps at the ends', () => {
    expect(moveTabBy(['calendar', 'slack', 'todo'], 'todo', -1)).toEqual(['calendar', 'todo', 'slack']);
    expect(moveTabBy(['calendar', 'slack', 'todo'], 'calendar', -5)).toEqual(['calendar', 'slack', 'todo']);
  });
});
