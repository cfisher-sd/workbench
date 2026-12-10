// Slack, read through your claude.ai Slack connector by a headless, read-only Claude run (the "bridge"):
// mentions and DMs from the last 48 hours, plus saved items. Workbench keeps no Slack token.
//
// Each refresh is two runs at once: one lists the messages, the other only lists the permalinks of what
// you wrote since. The connector can't see read state or reactions, so the rule for "handled" lives here,
// worked out from those permalinks (they carry the channel, timestamp and thread):
//   - a mention in a thread is handled when you replied later in that thread;
//   - a top-level channel mention is handled when you replied later in the thread it started (a later
//     top-level message in the channel doesn't count: it may be about something else);
//   - a DM or group DM is handled when you wrote anything later in that conversation;
//   - any of them is handled when you marked it Done in Workbench (for an emoji or an answer elsewhere).
// Saved items are your own reminders, never "handled".

export type SlackKind = 'mention' | 'dm' | 'saved';

export interface SlackItem {
  /** kind:channel:ts */
  id: string;
  kind: SlackKind;
  channelId: string;
  /** #channel, or the other person for a DM. */
  channelName: string;
  author: string;
  text: string;
  /** ISO time it was posted. */
  at: string;
  permalink: string;
  handled: 'replied' | 'done' | null;
}

export interface SlackState {
  items: SlackItem[];
  fetchedAt: string | null;
  refreshing: boolean;
  error: string | null;
  /** "haiku · 41.2s · $0.031" */
  detail: string | null;
  /** Ids you marked Done; kept for a week, past the 48 hours an item is listed. */
  done: { id: string; at: string }[];
}

export function emptySlackState(): SlackState {
  return { items: [], fetchedAt: null, refreshing: false, error: null, detail: null, done: [] };
}

export interface SlackSettings {
  /** Off until you turn it on: every refresh is a Claude run. */
  enabled: boolean;
  /** Minutes between refreshes. */
  everyMinutes: number;
  /** The bridge's model: an alias like haiku or sonnet. */
  model: string;
  /** Your Slack user id, learned by Test; saves the run a lookup. */
  userId: string;
  /** Your workspace's id (T…): with it, Slack links open in the Slack app, not a browser tab. */
  teamId: string;
}

export function defaultSlackSettings(): SlackSettings {
  return { enabled: false, everyMinutes: 30, model: 'haiku', userId: '', teamId: '' };
}

export function normalizeSlackSettings(raw: unknown): SlackSettings {
  const d = defaultSlackSettings();
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const every = typeof r.everyMinutes === 'number' && Number.isFinite(r.everyMinutes) ? Math.round(r.everyMinutes) : d.everyMinutes;
  return {
    enabled: r.enabled === true,
    everyMinutes: Math.min(120, Math.max(5, every)),
    model: typeof r.model === 'string' && /^[a-z0-9.[\]-]{2,60}$/i.test(r.model) ? r.model : d.model,
    userId: typeof r.userId === 'string' && /^[UW][A-Z0-9]{2,20}$/.test(r.userId) ? r.userId : '',
    teamId: cleanTeamId(r.teamId),
  };
}

/** A workspace id (T…, or E… for an Enterprise Grid org), or '' if it isn't one. */
export function cleanTeamId(v: unknown): string {
  const t = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return /^[TE][A-Z0-9]{6,15}$/.test(t) ? t : '';
}

/**
 * The Slack app's own link to a message (`slack://channel?…`), which opens the desktop app without a
 * browser tab; null without a workspace id or for a link that isn't a message's.
 */
export function slackAppLink(permalink: string, teamId: string): string | null {
  const team = cleanTeamId(teamId);
  const ref = team ? parsePermalink(permalink) : null;
  if (!ref) return null;
  const q = new URLSearchParams({ team, id: ref.channelId, message: ref.ts });
  if (ref.threadTs) q.set('thread_ts', ref.threadTs);
  return `slack://channel?${q.toString()}`;
}

/** Read-only Slack connector tools the bridge may use. */
export const SLACK_READ_TOOLS = [
  'mcp__claude_ai_Slack__slack_search_public_and_private',
  'mcp__claude_ai_Slack__slack_read_channel',
  'mcp__claude_ai_Slack__slack_read_thread',
  'mcp__claude_ai_Slack__slack_read_user_profile',
  'mcp__claude_ai_Slack__slack_search_users',
];

/** Every Slack connector tool that changes something: hidden from the run outright. */
export const SLACK_WRITE_TOOLS = [
  'slack_add_list_record',
  'slack_add_reaction',
  'slack_complete_file_upload',
  'slack_create_canvas',
  'slack_create_conversation',
  'slack_create_list',
  'slack_get_file_upload_url',
  'slack_schedule_message',
  'slack_send_message',
  'slack_send_message_draft',
  'slack_update_canvas',
  'slack_update_list',
  'slack_update_list_record',
].map((t) => `mcp__claude_ai_Slack__${t}`);

/** The listing run's answer, as a JSON Schema (draft-07 keywords) for `--json-schema`. */
export const SLACK_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      maxItems: 60,
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['mention', 'dm', 'saved'] },
          channelId: { type: 'string', description: 'Slack channel or DM id, e.g. C0123 or D0123' },
          channelName: { type: 'string', description: '#channel name, or the other person for a DM' },
          author: { type: 'string', description: 'display name of the sender' },
          authorId: { type: 'string', description: 'Slack user id of the sender (the ID after From)' },
          senderEmail: { type: 'string', description: 'the email shown after From, or "" when none is shown (apps and bots)' },
          text: { type: 'string', description: 'message text, at most 400 characters' },
          ts: { type: 'string', description: 'Message_ts, e.g. 1731700000.123456' },
          permalink: { type: 'string', description: 'the Permalink URL exactly as given' },
        },
        required: ['kind', 'channelId', 'channelName', 'author', 'authorId', 'senderEmail', 'text', 'ts', 'permalink'],
      },
    },
  },
  required: ['items'],
} as const;

const sinceOf = (now: Date) => {
  const since = new Date(now.getTime() - 48 * 3_600_000).toISOString().slice(0, 10);
  // Slack search's `after` takes a Unix timestamp; the start of that day (UTC) covers everything listed.
  return { since, sinceUnix: Date.parse(`${since}T00:00:00Z`) / 1000 };
};

/** Slack user ids, checked before they go into a search filter. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/;

/**
 * What the listing run is asked. `skip` holds senders learned to be apps (GitHub, Jira, Calendar…): left
 * in, they fill every page of DM results.
 */
export function slackPrompt(userId: string, now: Date, skip: readonly string[] = []): string {
  const { sinceUnix } = sinceOf(now);
  const who = userId ? `My Slack user id is ${userId}.` : 'First call slack_read_user_profile with no arguments to learn my user id (MY_ID below).';
  const me = userId || 'MY_ID';
  const not = [me, ...skip.filter((id) => USER_ID.test(id))].map((id) => `-from:<@${id}>`).join(' ');
  return `You are a data fetcher for a dashboard. Read Slack with the tools provided and return JSON only.
${who}

Use slack_search_public_and_private with response_format "detailed", include_context false, sort "timestamp",
limit 20, natural_language_query "", after "${sinceUnix}". Each result gives Channel (ID), From (name, email, ID),
Message_ts and Permalink.
1. kind "mention": keywords ["<@${me}>"], filters "${not}", channel_types "public_channel,private_channel".
   Follow the cursor for at most 1 more page.
2. kind "dm": filters "${not}", channel_types "im,mpim". Follow the cursor for at most 1 more page.
   One item per conversation (Channel ID): the newest message there.
3. kind "saved": filters "is:saved", no after. At most 15.

Rules: do not post, react, or change anything. Copy ts, channelId, authorId, senderEmail and the permalink exactly
as the tool gives them; senderEmail is "" when From shows no email. Keep each text under 400 characters. If a
search fails, return what you have. At most 60 items, newest first.`;
}

/** The other run's answer: just the links to your own recent messages. */
export const MINE_SCHEMA = {
  type: 'object',
  properties: { permalinks: { type: 'array', maxItems: 100, items: { type: 'string' } } },
  required: ['permalinks'],
} as const;

/** What the "what did I write" run is asked: a mechanical copy of search results. */
export function minePrompt(userId: string, now: Date): string {
  const { since, sinceUnix } = sinceOf(now);
  const who = userId ? '' : 'First call slack_read_user_profile with no arguments to learn my user id (MY_ID below).\n';
  return `You are a data fetcher. Return JSON only. ${who}
Call slack_search_public_and_private with filters "from:<@${userId || 'MY_ID'}>", after "${sinceUnix}", sort "timestamp",
response_format "detailed", include_context false, limit 20, natural_language_query "". Follow the cursor for up
to 4 more pages, stopping early when a page is short. Return the Permalink URL of every result exactly as given,
in order. Do nothing else: no other tools, no summaries. (Messages since ${since}.)`;
}

/** Slack markup → readable text. Mentions come both as `<@U123|Name>` and bare `<@U123>`. */
export function cleanSlackText(text: string): string {
  return text
    .replace(/<@([UW][A-Z0-9]+)\|([^>]+)>/g, (_m, _id: string, name: string) => `@${name}`)
    .replace(/<@([UW][A-Z0-9]+)>/g, '@someone')
    .replace(/<#([CG][A-Z0-9]+)\|([^>]*)>/g, (_m, id: string, name: string) => `#${name || id}`)
    .replace(/<#([CG][A-Z0-9]+)>/g, (_m, id: string) => `#${id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]+)>/g, '$1')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * Compares two Slack timestamps ("1731700000.000100") exactly: seconds and the fraction apart, since
 * the whole is past what a float holds.
 */
export function compareTs(a: string, b: string): number {
  const split = (ts: string): [number, string] => {
    const [sec = '0', frac = ''] = ts.trim().split('.');
    return [Number.parseInt(sec, 10) || 0, frac.padEnd(6, '0').slice(0, 6)];
  };
  const [as, af] = split(a);
  const [bs, bf] = split(b);
  if (as !== bs) return as - bs;
  return af < bf ? -1 : af > bf ? 1 : 0;
}

export interface SlackRef {
  channelId: string;
  ts: string;
  /** The thread it's in, or the one it started; null when it's a plain message. */
  threadTs: string | null;
}

const tsOk = (v: unknown): v is string => typeof v === 'string' && /^\d{9,11}(\.\d{1,6})?$/.test(v);
const SLACK_LINK = /^https:\/\/(?:[a-z0-9-]+\.)+slack\.com\//i;

/** A Slack permalink's channel, timestamp and thread: `/archives/C123/p1731700000123456?thread_ts=…`. */
export function parsePermalink(url: string): SlackRef | null {
  if (!SLACK_LINK.test(url)) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const m = /\/archives\/([A-Z][A-Z0-9]{1,20})\/p(\d{10})(\d{6})\b/.exec(u.pathname);
  if (!m) return null;
  const thread = u.searchParams.get('thread_ts');
  return { channelId: m[1]!, ts: `${m[2]}.${m[3]}`, threadTs: tsOk(thread) ? thread : null };
}

/** Whether you've dealt with a mention or DM: by the rule at the top. */
export function handledFor(item: { kind: SlackKind; channelId: string; ts: string; threadTs: string | null }, mine: readonly SlackRef[]): SlackItem['handled'] {
  if (item.kind === 'saved') return null;
  const replied = mine.some((m) => {
    if (m.channelId !== item.channelId || compareTs(m.ts, item.ts) <= 0) return false;
    if (item.kind === 'dm') return true;
    return m.threadTs !== null && m.threadTs === (item.threadTs ?? item.ts);
  });
  return replied ? 'replied' : null;
}

const str = (v: unknown, max = 500): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

/** The "what did I write" run's answer as references; anything that isn't a Slack message link is dropped. */
export function mineFrom(raw: unknown): SlackRef[] {
  const links = (raw && typeof raw === 'object' ? (raw as { permalinks?: unknown }).permalinks : null) ?? [];
  return (Array.isArray(links) ? links : []).flatMap((l) => {
    const r = typeof l === 'string' ? parsePermalink(l) : null;
    return r ? [r] : [];
  });
}

/**
 * The listing run's answer as items, checked again here: anything malformed is dropped, links must be
 * Slack's, and the channel, timestamp and thread come from the link rather than the model. Anything in a
 * DM (D…) is a DM, one per conversation; your own messages are dropped. `mine` is null when that run
 * failed: then nothing is marked replied.
 */
export function slackItemsFrom(raw: unknown, mine: readonly SlackRef[] | null = [], opts: { userId?: string; done?: ReadonlySet<string> } = {}): SlackItem[] {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { items?: unknown };
  const own = new Set((mine ?? []).map((m) => `${m.channelId}:${m.ts}`));
  const out: SlackItem[] = [];
  for (const x of Array.isArray(r.items) ? r.items.slice(0, 60) : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    let kind = (['mention', 'dm', 'saved'] as const).find((k) => k === o.kind);
    const permalink = str(o.permalink, 500);
    const ref = permalink ? parsePermalink(permalink) : null;
    if (!kind || !permalink || !ref) continue;
    if (kind === 'mention' && ref.channelId.startsWith('D')) kind = 'dm';
    if (kind !== 'saved' && (own.has(`${ref.channelId}:${ref.ts}`) || (opts.userId && o.authorId === opts.userId))) continue;
    // Apps and bots (no email after From): notifications, not people waiting on you.
    if (kind !== 'saved' && isApp(o)) continue;
    const id = `${kind}:${ref.channelId}:${ref.ts}`;
    if (out.some((i) => i.id === id)) continue;
    const handled = handledFor({ kind, ...ref }, mine ?? []) ?? (kind !== 'saved' && opts.done?.has(id) ? 'done' : null);
    out.push({
      id,
      kind,
      channelId: ref.channelId,
      channelName: str(o.channelName, 100) ?? '',
      author: str(o.author, 100) ?? '',
      text: cleanSlackText(str(o.text, 400) ?? ''),
      at: new Date(Number.parseFloat(ref.ts) * 1000).toISOString(),
      permalink,
      handled,
    });
  }
  out.sort((a, b) => b.at.localeCompare(a.at));
  // One DM item per conversation: the newest.
  const seen = new Set<string>();
  return out.filter((i) => i.kind !== 'dm' || (!seen.has(i.channelId) && seen.add(i.channelId)));
}

const isApp = (o: Record<string, unknown>) => typeof o.senderEmail === 'string' && !o.senderEmail.includes('@');

/** Senders the run showed with no email: apps, left out of later searches. */
export function appSendersFrom(raw: unknown): string[] {
  const items = (raw && typeof raw === 'object' ? (raw as { items?: unknown }).items : null) ?? [];
  const ids = (Array.isArray(items) ? items : []).flatMap((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return o.kind !== 'saved' && isApp(o) && typeof o.authorId === 'string' && USER_ID.test(o.authorId) ? [o.authorId] : [];
  });
  return [...new Set(ids)];
}

/** Mentions and DMs you haven't dealt with: what lights the Slack tab and goes in the morning briefing. */
export function waitingOnYou(items: readonly SlackItem[]): SlackItem[] {
  return items.filter((i) => i.kind !== 'saved' && i.handled === null);
}
