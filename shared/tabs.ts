import type { TabId } from './types.ts';

export const ALL_TABS: readonly TabId[] = ['calendar', 'slack', 'todo', 'agents', 'assistant'];

export const TAB_LABELS: Record<TabId, string> = {
  calendar: 'Calendar',
  slack: 'Slack',
  todo: 'TODO',
  agents: 'Agents',
  assistant: 'Assistant',
};

/** What each tab will do, and the build phase it lands in. Shown on its placeholder until then. */
export const TAB_PLANS: Record<TabId, { phase: string; does: string }> = {
  calendar: { phase: 'Phase 2', does: 'Today and the next 7 days from Google Calendar, with meeting warnings 10 and 2 minutes before.' },
  slack: { phase: 'Phase 2b', does: 'Mentions and DMs from the last 48 hours, plus saved items, read through the Claude bridge.' },
  todo: { phase: 'Phase 3', does: 'Your to-do list, with due dates, that can feed agent sessions.' },
  agents: { phase: 'Phases 4–7', does: 'Claude Code sessions in worktrees: terminal view, decisions, artifacts, and finishing the work.' },
  assistant: { phase: 'Phase 8', does: 'One Claude thread per day, with a morning update on weekdays.' },
};

export function isTabId(value: unknown): value is TabId {
  return typeof value === 'string' && (ALL_TABS as readonly string[]).includes(value);
}

/** Keeps known ids in the given order, drops unknown or repeated ones, and appends any missing tab. */
export function normalizeOrder(order: unknown): TabId[] {
  const out: TabId[] = [];
  if (Array.isArray(order)) {
    for (const id of order) {
      if (isTabId(id) && !out.includes(id)) {
        out.push(id);
      }
    }
  }
  for (const id of ALL_TABS) {
    if (!out.includes(id)) {
      out.push(id);
    }
  }
  return out;
}

/** Known, unrepeated tab ids. */
export function normalizeHidden(hidden: unknown): TabId[] {
  if (!Array.isArray(hidden)) {
    return [];
  }
  return ALL_TABS.filter((t) => hidden.includes(t));
}

/** The sidebar's tabs: the order, less the hidden ones. */
export function visibleTabs(order: readonly TabId[], hidden: readonly TabId[]): TabId[] {
  return order.filter((t) => !hidden.includes(t));
}

/** Moves `id` up (negative) or down (positive) by `delta` places, clamped to the ends. */
export function moveTabBy(order: readonly TabId[], id: TabId, delta: number): TabId[] {
  const from = order.indexOf(id);
  if (from === -1) {
    return [...order];
  }
  const out = order.filter((t) => t !== id);
  out.splice(Math.max(0, Math.min(out.length, from + delta)), 0, id);
  return out;
}
