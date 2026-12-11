// What each item's own chat (a thread's or initiative's, in the agent panel) is doing, as a light in the
// explorer; and, for a folded row, the most pressing light among what's under it.

import { hasOwnChat, ownChat, type Session } from './agents.ts';
import type { Item } from './items.ts';

/** needs-you: waiting on your answer; idle: finished its turn, your move; working; waiting: at the prompt; off: not running. */
export type ChatLight = 'needs-you' | 'idle' | 'working' | 'waiting' | 'off';

/** Most pressing first. */
const RANK: Record<ChatLight, number> = { 'needs-you': 4, idle: 3, working: 2, waiting: 1, off: 0 };

export const LIGHT_LABEL: Record<ChatLight, string> = {
  'needs-you': 'Its chat needs you',
  idle: 'Its chat finished its turn: your move',
  working: 'Its chat is working',
  waiting: 'Its chat is at the prompt',
  off: 'Its chat isn’t running',
};

export function chatLight(s: Pick<Session, 'terminal' | 'activity'>): ChatLight {
  if (!s.terminal) return 'off';
  if (s.activity === 'needs-you') return 'needs-you';
  if (s.activity === 'idle') return 'idle';
  if (s.activity === null) return 'waiting';
  return 'working';
}

/** The more pressing of two lights. */
export function morePressing(a: ChatLight | undefined, b: ChatLight): ChatLight {
  return a === undefined || RANK[b] > RANK[a] ? b : a;
}

/**
 * Every item's own chat light (`own`), and for every item the most pressing light of the chats under it
 * (`within`), to show on a folded row. Chats that aren't running don't count there.
 */
export function chatLights(items: readonly Item[], sessions: readonly Session[]): { own: Map<string, ChatLight>; within: Map<string, ChatLight> } {
  const own = new Map<string, ChatLight>();
  const within = new Map<string, ChatLight>();
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const item of items) {
    if (!hasOwnChat(item.kind)) continue;
    const chat = ownChat(sessions, item.id);
    if (!chat) continue;
    const light = chatLight(chat);
    own.set(item.id, light);
    if (light === 'off') continue;
    const seen = new Set<string>();
    for (let up = byId.get(item.parentId ?? ''); up && !seen.has(up.id); up = byId.get(up.parentId ?? '')) {
      seen.add(up.id);
      within.set(up.id, morePressing(within.get(up.id), light));
    }
  }
  return { own, within };
}
