import { describe, expect, it } from 'vitest';
import type { Session } from '../agents.ts';
import { chatLight, chatLights } from '../chatLights.ts';
import type { Item } from '../items.ts';

const item = (id: string, kind: Item['kind'], parentId: string | null = null) => ({ id, kind, parentId }) as Item;
const chat = (itemId: string, terminal: boolean, activity: Session['activity'], createdAt = '2026-12-10T00:00:00Z') =>
  ({ id: `c-${itemId}-${createdAt}`, kind: 'chat', itemId, day: null, terminal, activity, createdAt }) as Session;

describe('chat lights', () => {
  it('reads what a chat is doing', () => {
    expect(chatLight({ terminal: false, activity: 'needs-you' })).toBe('off');
    expect(chatLight({ terminal: true, activity: 'needs-you' })).toBe('needs-you');
    expect(chatLight({ terminal: true, activity: 'idle' })).toBe('idle');
    expect(chatLight({ terminal: true, activity: 'working' })).toBe('working');
    expect(chatLight({ terminal: true, activity: null })).toBe('waiting');
  });

  it('lights each item’s own chat, and its ancestors with the most pressing one under them', () => {
    const items = [item('p', 'project'), item('i', 'initiative', 'p'), item('sub', 'initiative', 'i'), item('a', 'thread', 'sub'), item('b', 'thread', 'i'), item('c', 'thread', 'i'), item('t', 'task', 'a')];
    const sessions = [chat('i', true, 'working'), chat('a', true, 'needs-you'), chat('b', true, 'idle'), chat('c', false, null), chat('t', true, 'needs-you')];
    const { own, within } = chatLights(items, sessions);
    expect(Object.fromEntries(own)).toEqual({ i: 'working', a: 'needs-you', b: 'idle', c: 'off' });
    expect(Object.fromEntries(within)).toEqual({ p: 'needs-you', i: 'needs-you', sub: 'needs-you' });
  });

  it('uses the newest chat about an item', () => {
    const { own } = chatLights([item('a', 'thread')], [chat('a', true, 'needs-you', '2026-12-01T00:00:00Z'), chat('a', false, null, '2026-12-09T00:00:00Z')]);
    expect(own.get('a')).toBe('off');
  });
});
