// Plan my day: one headless Claude run (no session, no terminal) that reads what Workbench knows about
// your day and answers with what needs you, in order, and a rough schedule. Claude only points at things
// by the refs it's given (task:…, jira:…, review:…), so every title, link and button on the plan comes
// from Workbench, never from the model. Tasks it thinks you're missing go to the Assistant tab as a
// proposed batch.

import type { Session } from './agents.ts';
import type { Item } from './items.ts';
import type { JiraTicket } from './jira.ts';
import type { Meeting } from './meetings.ts';
import type { ReviewRequest } from './reviews.ts';
import type { SlackItem } from './slack.ts';
import { ADJUST_MAX, adjusted, POINTS, Scorer, scoreLine, withPart, type Score } from './planScore.ts';

export type SourceKind = 'meeting' | 'task' | 'jira' | 'session' | 'review' | 'slack';

/** Something on your plate, as Claude is shown it and as the plan shows it. */
export interface PlanSource {
  /** "task:<id>", "jira:SNAP-1", "review:<url>"… */
  ref: string;
  kind: SourceKind;
  title: string;
  /** One line of facts: due, status, who, where. */
  detail: string;
  url: string | null;
  /** The Workbench id it opens: item, session or meeting. */
  id: string | null;
  /** How much it needs you, from what Workbench knows (see planScore.ts). */
  score: Score;
  /** A message's own words, shown in the card's body (the title says who and where). */
  quote?: string;
}

export type When = 'now' | 'today' | 'this-week';

export interface PlanEntry {
  source: PlanSource;
  why: string;
  action: string;
  when: When;
  /** Its score with Claude's nudge, if any; missing on plans made before scores. */
  score?: Score;
  /** You tagged it for today: the day you did. */
  tagged?: string;
  /** It's on the plan only because you tagged it (Claude didn't write it up). */
  added?: boolean;
}

/** Something you tagged for today. It stays until you untag it, mark it ✓, or it's dealt with. */
export interface TodayTag {
  /** A plan ref: task:…, jira:…, slack:…, review:… */
  ref: string;
  /** The local day you tagged it, YYYY-MM-DD. */
  day: string;
}

/** Refs you can tag: things on your plate that aren't Workbench's own sessions or meetings. */
export const TAGGABLE = /^(task|jira|slack|review):/;

/** The score part a tag adds: "you tagged it for today", or since when if it's carried over. */
export function tagLabel(tag: TodayTag, day: string): string {
  return tag.day === day ? 'you tagged it for today' : `you tagged it for ${tag.day}, carried over`;
}

export interface PlanBlock {
  start: string;
  end: string;
  label: string;
  ref: string | null;
}

export interface DayPlan {
  /** Local day, YYYY-MM-DD. */
  day: string;
  summary: string;
  attention: PlanEntry[];
  schedule: PlanBlock[];
  /** The proposed batch of new tasks, if it suggested any. */
  proposalId: string | null;
  /** What you did with each entry, by its source's ref; unmarked ones aren't here. */
  marks?: Record<string, PlanMark>;
}

export type PlanMark = 'done' | 'ignored';

export interface PlanState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  plan: DayPlan | null;
  error: string | null;
  /** "sonnet · 52.1s · $0.210" */
  detail: string | null;
  /** What you tagged for today. */
  tags: TodayTag[];
}

export function emptyPlanState(): PlanState {
  return { running: false, startedAt: null, finishedAt: null, plan: null, error: null, detail: null, tags: [] };
}

export interface PlanInput {
  now: Date;
  calendarLive: boolean;
  /** Today's meetings. */
  meetings: readonly Meeting[];
  /** Every item; open tasks are picked here. */
  items: readonly Item[];
  /** Tickets assigned to you that aren't done. */
  tickets: readonly JiraTicket[];
  /** Jira keys new to you (not on any item yet). */
  inbox: readonly string[];
  sessions: readonly Session[];
  reviews: readonly ReviewRequest[];
  /** Mentions and DMs waiting on you; null when Slack is off. */
  slack: readonly SlackItem[] | null;
  /** What you tagged for today: always listed, and scored higher. */
  tags?: readonly TodayTag[];
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const oneLine = (s: string, max = 160) => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** Everything Claude may point at, with refs. Open tasks: due or flagged first, at most 80. */
export function planSources(b: PlanInput): PlanSource[] {
  const out: PlanSource[] = [];
  const day = localDay(b.now);
  const score = new Scorer({ now: b.now, day, items: b.items, tickets: b.tickets, meetings: b.meetings });
  const tagged = new Map((b.tags ?? []).map((t) => [t.ref, t]));
  for (const m of b.meetings.filter((m) => m.responseStatus !== 'declined').sort((x, y) => x.start.localeCompare(y.start))) {
    const answer = m.responseStatus === 'needsAction' ? ', not answered' : m.responseStatus === 'tentative' ? ', tentative' : '';
    out.push({ ref: `meeting:${m.id}`, kind: 'meeting', title: m.title, detail: `${m.allDay ? 'all day' : `${hhmm(m.start)}–${hhmm(m.end)}`}${answer}`, url: m.joinUrl ?? m.htmlLink ?? null, id: m.id, score: score.meeting(m) });
  }
  const byId = new Map(b.items.map((i) => [i.id, i]));
  const urgency = (i: Item) => (tagged.has(`task:${i.id}`) ? -1 : i.flag ? 0 : i.due && i.due < day ? 1 : i.due === day ? 2 : i.due ? 3 : 4);
  const tasks = b.items.filter((i) => i.kind === 'task' && i.status === 'open').sort((x, y) => urgency(x) - urgency(y) || (x.due ?? '9').localeCompare(y.due ?? '9'));
  for (const t of tasks.slice(0, 80)) {
    const parent = t.parentId ? byId.get(t.parentId)?.title : undefined;
    const facts = [
      t.stage === 'doing' ? 'in progress' : t.stage === 'blocked' ? 'blocked' : '',
      t.due ? (t.due < day ? `overdue (due ${t.due})` : t.due === day ? 'due today' : `due ${t.due}`) : '',
      t.flag ? `flagged: ${oneLine(t.flag.text, 80)}` : '',
      parent ? `under “${parent}”` : '',
      t.links.some((l) => l.type === 'jira') ? `Jira ${t.links.flatMap((l) => (l.type === 'jira' ? [l.key] : [])).join(', ')}` : '',
      t.notes ? `notes: ${oneLine(t.notes, 120)}` : '',
    ].filter(Boolean);
    out.push({ ref: `task:${t.id}`, kind: 'task', title: t.title, detail: facts.join('; ') || 'open', url: null, id: t.id, score: score.task(t) });
  }
  const inbox = new Set(b.inbox);
  for (const k of b.tickets.slice(0, 60)) {
    out.push({ ref: `jira:${k.key}`, kind: 'jira', title: `${k.key}: ${k.summary}`, detail: `${k.issueType}, ${k.status}${k.priority ? `, ${k.priority} priority` : ''}${k.due ? `, due ${k.due}` : ''}${inbox.has(k.key) ? ', new to me (not on a task yet)' : ''}`, url: k.url, id: k.key, score: score.ticket(k) });
  }
  for (const s of b.sessions.filter((s) => s.status !== 'failed')) {
    const state = s.activity === 'needs-you' ? `needs me: ${s.activityNote ?? 'waiting on an answer'}` : s.activity === 'working' ? 'working' : s.terminal ? 'waiting for my next message' : 'closed';
    const pr = s.pr ? `, PR #${s.pr.number} ${s.pr.state.toLowerCase()}${s.pr.draft ? ' draft' : ''}` : '';
    out.push({ ref: `session:${s.id}`, kind: 'session', title: s.title, detail: `${s.kind === 'chat' ? 'chat' : `agent on ${s.branch}`}: ${state}${pr}`, url: s.pr?.url ?? null, id: s.id, score: score.session(s) });
  }
  for (const r of b.reviews) {
    out.push({ ref: `review:${r.url}`, kind: 'review', title: `${r.repo}#${r.number} ${r.title}`, detail: `review requested by ${r.author}${r.draft ? ', draft' : ''}, updated ${r.updatedAt.slice(0, 10)}`, url: r.url, id: null, score: score.review(r) });
  }
  for (const m of b.slack ?? []) {
    out.push({ ref: `slack:${m.id}`, kind: 'slack', title: m.kind === 'dm' ? m.author : `${m.author} in ${m.channelName}`, quote: oneLine(m.text, 600), detail: `${m.kind === 'dm' ? 'a DM to me, ' : ''}${m.at.slice(0, 16).replace('T', ' ')} UTC, not answered`, url: m.permalink, id: null, score: score.slack(m) });
  }
  // What you tagged scores higher, whatever else it has.
  return out.map((src) => {
    const tag = tagged.get(src.ref);
    return tag ? { ...src, score: withPart(src.score, { label: tagLabel(tag, day), points: POINTS.tagged }) } : src;
  });
}

export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The run's answer, as a JSON Schema for `--json-schema`. */
export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '2–4 sentences: the shape of the day and the one thing that matters most' },
    attention: {
      type: 'array',
      maxItems: 25,
      description: 'what needs me, most important first; only things that need me, not everything',
      items: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'a ref exactly as listed, e.g. task:… or jira:SNAP-1' },
          why: { type: 'string', description: 'one line: why it needs me now' },
          action: { type: 'string', description: 'one line: the concrete next step' },
          when: { type: 'string', enum: ['now', 'today', 'this-week'] },
          adjust: { type: 'integer', minimum: -ADJUST_MAX, maximum: ADJUST_MAX, description: 'change to its score; 0 unless something you read or see changes it' },
          adjustReason: { type: 'string', description: 'one line: what you read that changes it; required when adjust is not 0' },
        },
        required: ['ref', 'why', 'action', 'when'],
      },
    },
    schedule: {
      type: 'array',
      maxItems: 20,
      description: 'the rest of today in order: meetings as they are, focus blocks around them',
      items: {
        type: 'object',
        properties: {
          start: { type: 'string', description: 'HH:MM, 24-hour, local' },
          end: { type: 'string', description: 'HH:MM' },
          label: { type: 'string' },
          ref: { type: ['string', 'null'], description: 'the ref it is for, if any' },
        },
        required: ['start', 'end', 'label'],
      },
    },
    newTasks: {
      type: 'array',
      maxItems: 10,
      description: 'tasks I should have but don’t (e.g. for a new ticket or a Slack ask); I review them before they are added',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          notes: { type: 'string' },
          due: { type: 'string', description: 'YYYY-MM-DD, only for a real date' },
          parentId: { type: 'string', description: 'id of an initiative (from an item id below) it belongs under' },
          jira: { type: 'array', items: { type: 'string' } },
          urls: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' },
        },
        required: ['title'],
      },
    },
  },
  required: ['summary', 'attention', 'schedule'],
} as const;

/** What the run is asked: the day, each source with its ref, and the rules. */
export function planPrompt(b: PlanInput, sources: readonly PlanSource[]): string {
  const initiatives = b.items.filter((i) => i.kind === 'initiative' && i.status === 'open').slice(0, 40);
  const group = (kind: SourceKind, title: string, none: string) => {
    const s = sources.filter((x) => x.kind === kind);
    return [`${title}:`, ...(s.length ? s.map((x) => `- [${x.ref}] ${x.title}${x.quote ? `: “${oneLine(x.quote, 200)}”` : ''} (${x.detail}) · score ${x.score.total}${x.score.parts.length ? `: ${scoreLine(x.score)}` : ''}`) : [`- ${none}`]), ''];
  };
  return [
    `Plan my day. It’s ${b.now.toDateString()}, ${hhmm(b.now.toISOString())} local time. Below is everything my Workbench knows; each line starts with its ref.`,
    '',
    ...group('meeting', 'Meetings today', b.calendarLive ? 'none' : '(calendar not connected)'),
    ...group('task', 'My open tasks', 'none'),
    ...group('jira', 'Jira tickets assigned to me, not done', 'none'),
    ...group('session', 'Claude agent sessions and chats', 'none'),
    ...group('review', 'Pull requests waiting on my review', 'none'),
    ...(b.slack ? group('slack', 'Slack mentions and DMs I haven’t answered (last 48 hours)', 'none') : ['Slack: not connected to Workbench.', '']),
    ...((b.tags ?? []).length
      ? ['I tagged these for today; each must be in attention, with a when, why and next step:', ...(b.tags ?? []).map((t) => `- [${t.ref}]${t.day === localDay(b.now) ? '' : ` (tagged ${t.day}, carried over)`}`), '']
      : []),
    'My initiatives (for newTasks.parentId):',
    ...(initiatives.length ? initiatives.map((i) => `- ${i.id}: ${i.title}`) : ['- none']),
    '',
    'You may read Jira and Slack with the tools provided to judge urgency (a ticket’s priority or comments, a',
    'thread’s ask), but only where it changes the order; at most 8 tool calls. Change nothing: no posting,',
    'commenting, transitioning or reacting.',
    '',
    'Each line ends with a score, 0–100, that Workbench worked out from what it knows: initiative importance,',
    'due dates, Jira priority and status, who is waiting on me, today’s meetings, flags and recent activity.',
    `The plan is ordered by score. Don’t re-weigh what the score already counts. Use adjust (−${ADJUST_MAX} to +${ADJUST_MAX})`,
    'only when something you read or can see changes how much it needs me (a thread says it’s urgent, a ticket',
    'comment says it’s blocked or no longer needed), and say what in adjustReason.',
    '',
    'Answer with:',
    '- summary: the shape of the day and what matters most.',
    '- attention: only what needs me, each with a ref exactly as listed above and a when. Skip',
    '  things that are fine on their own (an agent that is working, a meeting with nothing to prepare).',
    '- schedule: the rest of today from now, meetings as they are and focus blocks for the top items.',
    '- newTasks: only for something that needs a task I don’t have (say, a new ticket or a Slack ask); never',
    '  for something already listed as a task.',
  ].join('\n');
}

/** A plan saved before Slack titles and words were apart ("DM from Sam: “…”"): split now, a DM titled by its sender. */
export function splitOldSlack(plan: DayPlan): DayPlan {
  const split = (s: PlanSource): PlanSource => {
    if (s.kind !== 'slack') return s;
    if (s.quote !== undefined) return s.title.startsWith('DM from ') ? { ...s, title: s.title.slice(8) } : s;
    const m = /^(.*?): “([\s\S]*)”$/.exec(s.title);
    return m ? { ...s, title: m[1]!.replace(/^DM from /, ''), quote: m[2]! } : s;
  };
  return { ...plan, attention: plan.attention.map((e) => ({ ...e, source: split(e.source) })) };
}

/** An entry for something you tagged that Claude hasn't written up. */
export function taggedEntry(source: PlanSource, tag: TodayTag): PlanEntry {
  return { source, why: 'You tagged it for today.', action: '', when: 'today', score: source.score, tagged: tag.day, added: true };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const text = (v: unknown, max: number) => (typeof v === 'string' ? oneLine(v, max) : '');

/** The run's answer made safe: entries for unknown refs dropped, one per ref, times checked. */
export function planFrom(raw: unknown, sources: readonly PlanSource[], day: string, tags: readonly TodayTag[] = []): Omit<DayPlan, 'proposalId'> & { newTasks: unknown[] } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const byRef = new Map(sources.map((s) => [s.ref, s]));
  const seen = new Set<string>();
  const attention: PlanEntry[] = [];
  for (const x of Array.isArray(r.attention) ? r.attention.slice(0, 25) : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    const source = typeof o.ref === 'string' ? byRef.get(o.ref.trim()) : undefined;
    if (!source || seen.has(source.ref)) continue;
    seen.add(source.ref);
    const when: When = o.when === 'now' || o.when === 'this-week' ? o.when : 'today';
    attention.push({ source, why: text(o.why, 300), action: text(o.action, 300), when, score: adjusted(source.score, o.adjust, o.adjustReason) });
  }
  // What you tagged is on the plan whatever Claude said.
  for (const t of tags) {
    const source = byRef.get(t.ref);
    const entry = attention.find((e) => e.source.ref === t.ref);
    if (entry) entry.tagged = t.day;
    else if (source) attention.push(taggedEntry(source, t));
  }
  // Highest score first; ties keep Claude's order.
  attention.sort((a, b) => (b.score?.total ?? 0) - (a.score?.total ?? 0));
  const schedule: PlanBlock[] = [];
  for (const x of Array.isArray(r.schedule) ? r.schedule.slice(0, 20) : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (typeof o.start !== 'string' || typeof o.end !== 'string' || !TIME.test(o.start) || !TIME.test(o.end) || o.end <= o.start) continue;
    const label = text(o.label, 200);
    if (!label) continue;
    schedule.push({ start: o.start, end: o.end, label, ref: typeof o.ref === 'string' && byRef.has(o.ref) ? o.ref : null });
  }
  schedule.sort((a, b) => a.start.localeCompare(b.start));
  return { day, summary: text(r.summary, 1200), attention, schedule, newTasks: Array.isArray(r.newTasks) ? r.newTasks.slice(0, 10) : [] };
}

/** Read-only Jira and Confluence tools the planning run may use. */
export const ATLASSIAN_READ_TOOLS = ['getJiraIssue', 'searchJiraIssuesUsingJql', 'listJiraIssueComments', 'getConfluenceContent', 'searchConfluence', 'getAccessibleAtlassianResources', 'atlassianUserInfo'].map(
  (t) => `mcp__claude_ai_Atlassian_MCP__${t}`,
);

/** Atlassian tools that change something: hidden from the run outright. */
export const ATLASSIAN_WRITE_TOOLS = ['addOrEditJiraIssueComment', 'createJiraIssue', 'editJiraIssue', 'transitionJiraIssue', 'createConfluenceContent', 'updateConfluenceContent', 'executeWrite', 'executeDestructive', 'addGraphContext'].map(
  (t) => `mcp__claude_ai_Atlassian_MCP__${t}`,
);
