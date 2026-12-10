// The Assistant's day thread: on weekday mornings, a chat that starts with what Workbench knows about
// the day, and asks Claude for a short briefing. You keep talking in it through the day.

import type { Session } from './agents.ts';
import type { Item } from './items.ts';
import type { JiraTicket } from './jira.ts';
import type { Meeting } from './meetings.ts';
import type { ReviewRequest } from './reviews.ts';
import type { SlackItem } from './slack.ts';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Wednesday 9 December". */
export function longDate(d: Date): string {
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The day thread's title. */
export function dayTitle(d: Date): string {
  return `Today: ${longDate(d)}`;
}

/** Time to start the day's thread on its own: switched on, a weekday, and at or past the hour. */
export function dailyDue(now: Date, a: { daily: boolean; dailyAt: string }): boolean {
  if (!a.daily || now.getDay() === 0 || now.getDay() === 6) return false;
  const [h, m] = a.dailyAt.split(':').map(Number);
  return now.getHours() * 60 + now.getMinutes() >= h! * 60 + m!;
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export interface BriefingInput {
  now: Date;
  /** Today's, as the calendar has them; declined ones are left out here. */
  meetings: readonly Meeting[];
  /** Open tasks due today or before, and flagged items. */
  due: readonly Pick<Item, 'title' | 'due' | 'kind'>[];
  flagged: readonly Pick<Item, 'title' | 'flag'>[];
  /** New Jira tickets assigned to you, not on any item yet. */
  inbox: readonly Pick<JiraTicket, 'key' | 'summary' | 'status'>[];
  sessions: readonly Session[];
  reviews: readonly ReviewRequest[];
  /** Mentions and DMs you haven't dealt with; null when Slack is off. */
  slack?: readonly SlackItem[] | null;
  calendarLive: boolean;
}

/** What the day thread's Claude is told first: the day as Workbench sees it, and what to do with it. */
export function briefingPrompt(b: BriefingInput, folder: string): string {
  const lines = [`Good morning. It’s ${longDate(b.now)}, ${hhmm(b.now.toISOString())}. Here’s my day as my Workbench sees it.`, ''];

  const meetings = b.meetings.filter((m) => m.responseStatus !== 'declined').sort((x, y) => x.start.localeCompare(y.start));
  lines.push('Meetings:');
  if (!b.calendarLive) lines.push('- (calendar not connected)');
  else if (meetings.length === 0) lines.push('- none');
  for (const m of meetings) lines.push(`- ${m.allDay ? 'all day' : `${hhmm(m.start)}–${hhmm(m.end)}`} ${m.title}${m.responseStatus === 'needsAction' ? ' (not answered yet)' : m.responseStatus === 'tentative' ? ' (tentative)' : ''}`);

  lines.push('', 'Due today or overdue:');
  if (b.due.length === 0) lines.push('- nothing');
  for (const t of b.due) lines.push(`- ${t.title}${t.due ? ` (due ${t.due})` : ''}`);

  if (b.flagged.length > 0) {
    lines.push('', 'Flagged for my attention:');
    for (const f of b.flagged) lines.push(`- ${f.title}${f.flag ? `: ${f.flag.text}` : ''}`);
  }

  lines.push('', 'New Jira tickets assigned to me:');
  if (b.inbox.length === 0) lines.push('- none');
  for (const t of b.inbox.slice(0, 15)) lines.push(`- ${t.key}: ${t.summary} [${t.status}]`);
  if (b.inbox.length > 15) lines.push(`- …and ${b.inbox.length - 15} more`);

  const agents = b.sessions.filter((s) => s.kind === 'agent');
  if (agents.length > 0) {
    lines.push('', 'Agent sessions:');
    for (const s of agents) {
      const state =
        s.status === 'failed' ? 'failed to start' : s.activity === 'needs-you' ? `needs me: ${s.activityNote ?? ''}` : s.activity === 'idle' ? 'finished its turn, waiting for me' : s.terminal ? 'working' : 'not running';
      const pr = s.pr ? `; PR #${s.pr.number} ${s.pr.state === 'MERGED' ? 'merged, ready to finish' : s.pr.state === 'CLOSED' ? 'closed' : s.pr.draft ? 'draft' : 'open'}` : '';
      lines.push(`- ${s.title} (${s.branch}): ${state}${pr}`);
    }
  }

  lines.push('', 'Pull requests waiting on my review:');
  if (b.reviews.length === 0) lines.push('- none');
  for (const r of b.reviews.slice(0, 15)) lines.push(`- ${r.repo}#${r.number} “${r.title}” by ${r.author}${r.draft ? ' (draft)' : ''}`);
  if (b.reviews.length > 15) lines.push(`- …and ${b.reviews.length - 15} more`);

  if (b.slack) {
    lines.push('', 'Slack mentions and DMs I haven’t answered (last 48 hours):');
    if (b.slack.length === 0) lines.push('- none');
    for (const m of b.slack.slice(0, 15)) lines.push(`- ${m.kind === 'dm' ? `DM from ${m.author}` : `${m.author} in ${m.channelName}`}: “${m.text.slice(0, 160)}” (${m.permalink})`);
    if (b.slack.length > 15) lines.push(`- …and ${b.slack.length - 15} more`);
  }

  lines.push(
    '',
    `You’re in ${folder}. Use your tools to look further where it helps (Jira, Slack, mail, the code), but don’t change, send or post anything unless I ask.`,
    '',
    'Give me a short morning briefing, under 15 lines: what’s on today, what needs me first, and what you’d do in what order (fit focus work around the meetings). Then wait: I’ll keep using this chat through the day.',
    '',
    'The workbench tools see my tasks and initiatives. When something above needs a task I don’t have yet, offer to propose it (find_items first, then one propose_tasks batch); I add them myself on the Assistant tab.',
  );
  return lines.join('\n');
}
