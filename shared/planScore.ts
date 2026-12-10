// The day plan's score: how much each thing on your plate needs you, 0 to 100, worked out here from facts
// Workbench has, with every part named so you can see why. Claude then may nudge it (see ADJUST_MAX) for
// something it read, with a reason. Tune the weights in POINTS.

import type { Session } from './agents.ts';
import type { Item } from './items.ts';
import type { JiraTicket } from './jira.ts';
import type { Meeting } from './meetings.ts';
import type { ReviewRequest } from './reviews.ts';
import type { SlackItem } from './slack.ts';

export interface ScorePart {
  label: string;
  points: number;
}

export interface Score {
  total: number;
  parts: ScorePart[];
}

/** How far Claude may move a score, either way. */
export const ADJUST_MAX = 20;

export const POINTS = {
  importance: { 3: 20, 2: 10, 1: 0 } as Record<number, number>,
  initiativeTarget: 5,
  overdue: 30,
  dueToday: 25,
  dueTomorrow: 15,
  dueThisWeek: 8,
  priority: { highest: 15, blocker: 15, critical: 15, high: 10, medium: 4 } as Record<string, number>,
  inProgress: 8,
  flag: 15,
  recentDay: 8,
  recentDays: 4,
  onMeeting: 10,
  needsYou: 20,
  reviewWaiting: 15,
  dmWaiting: 15,
  mentionWaiting: 10,
  meetingSoon: 20,
  meetingLater: 10,
  inviteUnanswered: 5,
  pinnedInitiative: 10,
  /** You tagged it for today. */
  tagged: 25,
};

const IMPORTANCE = { 3: 'high', 2: 'medium', 1: 'low' } as Record<number, string>;

export interface ScoreInput {
  now: Date;
  /** Local day, YYYY-MM-DD. */
  day: string;
  items: readonly Item[];
  tickets: readonly JiraTicket[];
  /** Today's meetings. */
  meetings: readonly Meeting[];
}

function total(parts: ScorePart[]): Score {
  const kept = parts.filter((p) => p.points !== 0);
  return { total: Math.max(0, Math.min(100, kept.reduce((n, p) => n + p.points, 0))), parts: kept };
}

/** Whole days from `day` to `due` (both YYYY-MM-DD): negative when overdue. */
export function daysUntil(day: string, due: string): number {
  const at = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((at(due) - at(day)) / 86_400_000);
}

/** Scores for one day's plan. Build once, then score each thing. */
export class Scorer {
  private readonly b: ScoreInput;
  private readonly byId: Map<string, Item>;
  private readonly tickets: Map<string, JiraTicket>;
  /** Which open item links a Jira key. */
  private readonly itemForKey = new Map<string, Item>();

  constructor(b: ScoreInput) {
    this.b = b;
    this.byId = new Map(b.items.map((i) => [i.id, i]));
    this.tickets = new Map(b.tickets.map((t) => [t.key, t]));
    for (const i of b.items) {
      if (i.status !== 'open') continue;
      for (const l of i.links) if (l.type === 'jira' && !this.itemForKey.has(l.key)) this.itemForKey.set(l.key, i);
    }
  }

  /** The open initiative an item is, or sits under (through a thread, if it's in one). */
  private initiativeOf(i: Item | undefined): Item | null {
    let cur = i;
    for (let depth = 0; cur && depth < 3; depth++) {
      if (cur.kind === 'initiative') return cur.status === 'open' ? cur : null;
      if (cur.kind !== 'task' && cur.kind !== 'thread') return null;
      cur = cur.parentId ? this.byId.get(cur.parentId) : undefined;
    }
    return null;
  }

  private initiative(init: Item | null): ScorePart[] {
    if (!init) return [];
    const imp = init.importance ?? 2;
    const parts = [{ label: `“${init.title}”: ${IMPORTANCE[imp]} importance${init.importance === null ? ' (not set)' : ''}`, points: POINTS.importance[imp] ?? 0 }];
    if (init.pinnedFirst) parts.push({ label: `“${init.title}” is pinned`, points: POINTS.pinnedInitiative });
    if (init.due && daysUntil(this.b.day, init.due) <= 7) parts.push({ label: `initiative target ${init.due}`, points: POINTS.initiativeTarget });
    return parts;
  }

  private due(due: string | null | undefined, what: string): ScorePart[] {
    if (!due) return [];
    const d = daysUntil(this.b.day, due);
    if (d < 0) return [{ label: `${what} overdue ${-d} day${d === -1 ? '' : 's'}`, points: POINTS.overdue }];
    if (d === 0) return [{ label: `${what} due today`, points: POINTS.dueToday }];
    if (d === 1) return [{ label: `${what} due tomorrow`, points: POINTS.dueTomorrow }];
    if (d <= 7) return [{ label: `${what} due in ${d} days`, points: POINTS.dueThisWeek }];
    return [];
  }

  /** The most urgent of several due dates, one part. */
  private earliestDue(dates: { due: string | null | undefined; what: string }[]): ScorePart[] {
    const set = dates.filter((d): d is { due: string; what: string } => typeof d.due === 'string');
    if (!set.length) return [];
    const first = set.reduce((a, b) => (b.due < a.due ? b : a));
    return this.due(first.due, first.what);
  }

  private priority(tickets: readonly JiraTicket[]): ScorePart[] {
    let best: { t: JiraTicket; points: number } | null = null;
    for (const t of tickets) {
      const points = POINTS.priority[(t.priority ?? '').toLowerCase()] ?? 0;
      if (points > (best?.points ?? 0)) best = { t, points };
    }
    return best ? [{ label: `${best.t.key} priority ${best.t.priority}`, points: best.points }] : [];
  }

  private status(tickets: readonly JiraTicket[]): ScorePart[] {
    const t = tickets.find((x) => x.category === 'indeterminate');
    return t ? [{ label: `${t.key} in progress (${t.status})`, points: POINTS.inProgress }] : [];
  }

  private recency(iso: string | null | undefined, what = 'activity'): ScorePart[] {
    if (!iso) return [];
    const hours = (this.b.now.getTime() - Date.parse(iso)) / 3_600_000;
    if (!(hours >= -1)) return [];
    if (hours < 24) return [{ label: `${what} in the last day`, points: POINTS.recentDay }];
    if (hours < 72) return [{ label: `${what} in the last 3 days`, points: POINTS.recentDays }];
    return [];
  }

  /** A meeting still to come today that names one of these (a Jira key, an initiative's title). */
  private onMeeting(names: readonly string[]): ScorePart[] {
    const wanted = names.map((n) => n.toLowerCase()).filter((n) => n.length >= 4);
    if (!wanted.length) return [];
    const m = this.b.meetings.find((x) => !x.allDay && Date.parse(x.end) > this.b.now.getTime() && wanted.some((n) => `${x.title}\n${x.description ?? ''}`.toLowerCase().includes(n)));
    return m ? [{ label: `on today’s meeting “${m.title}”`, points: POINTS.onMeeting }] : [];
  }

  private latest(...isos: (string | null | undefined)[]): string | null {
    const set = isos.filter((x): x is string => typeof x === 'string' && x !== '');
    return set.length ? set.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
  }

  task(t: Item): Score {
    const keys = t.links.flatMap((l) => (l.type === 'jira' ? [l.key] : []));
    const tickets = keys.flatMap((k) => (this.tickets.has(k) ? [this.tickets.get(k)!] : []));
    const init = this.initiativeOf(t);
    return total([
      ...this.initiative(init),
      ...this.earliestDue([{ due: t.due, what: 'task' }, ...tickets.map((k) => ({ due: k.due, what: k.key }))]),
      ...this.priority(tickets),
      ...this.status(tickets),
      ...(t.flag ? [{ label: `flagged: ${t.flag.text.slice(0, 60)}`, points: POINTS.flag }] : []),
      ...this.recency(this.latest(t.updatedAt, ...tickets.map((k) => k.updated))),
      ...this.onMeeting([...keys, ...(init ? [init.title] : [])]),
    ]);
  }

  ticket(k: JiraTicket): Score {
    const init = this.initiativeOf(this.itemForKey.get(k.key));
    return total([
      ...this.initiative(init),
      ...this.due(k.due, k.key),
      ...this.priority([k]),
      ...this.status([k]),
      ...this.recency(k.updated, 'Jira update'),
      ...this.onMeeting([k.key, ...(init ? [init.title] : [])]),
    ]);
  }

  session(s: Session): Score {
    const init = this.initiativeOf(s.itemId ? this.byId.get(s.itemId) : undefined);
    return total([
      ...this.initiative(init),
      ...(s.activity === 'needs-you' ? [{ label: `waiting on you: ${s.activityNote ?? 'an answer'}`.slice(0, 90), points: POINTS.needsYou }] : []),
      ...this.recency(s.activityAt ?? s.updatedAt),
    ]);
  }

  review(r: ReviewRequest): Score {
    return total([{ label: `${r.author || 'someone'} is waiting on your review`, points: r.draft ? Math.round(POINTS.reviewWaiting / 2) : POINTS.reviewWaiting }, ...this.recency(r.updatedAt, 'PR update')]);
  }

  slack(m: SlackItem): Score {
    const waiting = m.kind === 'dm' ? { label: `${m.author} DMed you, not answered`, points: POINTS.dmWaiting } : { label: `${m.author} mentioned you, not answered`, points: POINTS.mentionWaiting };
    return total([waiting, ...this.recency(m.at, 'message')]);
  }

  meeting(m: Meeting): Score {
    const now = this.b.now.getTime();
    const start = Date.parse(m.start);
    const end = Date.parse(m.end);
    const parts: ScorePart[] = [];
    if (!m.allDay && end > now) {
      const mins = Math.round((start - now) / 60_000);
      if (mins <= 0) parts.push({ label: 'happening now', points: POINTS.meetingSoon });
      else if (mins <= 120) parts.push({ label: `starts in ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`}`, points: POINTS.meetingSoon });
      else parts.push({ label: 'later today', points: POINTS.meetingLater });
    }
    if (m.responseStatus === 'needsAction' && end > now) parts.push({ label: 'invite not answered', points: POINTS.inviteUnanswered });
    return total(parts);
  }
}

/** A score with Claude's nudge on top: kept only with a reason, and at most ADJUST_MAX either way. */
export function adjusted(base: Score, adjust: unknown, reason: unknown): Score {
  const n = typeof adjust === 'number' && Number.isFinite(adjust) ? Math.round(Math.max(-ADJUST_MAX, Math.min(ADJUST_MAX, adjust))) : 0;
  const why = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (n === 0 || !why) return base;
  return total([...base.parts, { label: `Claude: ${why}`, points: n }]);
}

/** A score with one more part. */
export function withPart(base: Score, part: ScorePart): Score {
  return total([...base.parts, part]);
}

/** A score without the parts whose label starts with `prefix`. */
export function withoutPart(base: Score, prefix: string): Score {
  return total(base.parts.filter((p) => !p.label.startsWith(prefix)));
}

/** "overdue 2 days +30, high importance +20" */
export function scoreLine(s: Score): string {
  return s.parts.map((p) => `${p.label} ${p.points > 0 ? '+' : ''}${p.points}`).join(', ');
}
