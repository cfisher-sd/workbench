// Slack, read through your claude.ai Slack connector by a headless, read-only Claude run (the "bridge"):
// mentions and DMs from the last 48 hours, plus saved items. Workbench keeps no Slack token.
//
// The connector can't see read state, but it can see what you wrote and what you reacted to. The run
// only reports those facts; the rule for "handled" lives here:
//   - a mention in a thread is handled when you replied later in that thread;
//   - a top-level channel mention is handled when you replied later in the thread it started (a later
//     top-level message in the channel doesn't count: it may be about something else);
//   - a DM or group DM is handled when you wrote anything later in that conversation;
//   - any of them is handled when you reacted to it.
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
  handled: 'replied' | 'reacted' | null;
}

export interface SlackState {
  items: SlackItem[];
  fetchedAt: string | null;
  refreshing: boolean;
  error: string | null;
  /** "Haiku · 41.2s · $0.031" */
  detail: string | null;
}

export function emptySlackState(): SlackState {
  return { items: [], fetchedAt: null, refreshing: false, error: null, detail: null };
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
}

export function defaultSlackSettings(): SlackSettings {
  return { enabled: false, everyMinutes: 10, model: 'haiku', userId: '' };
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
  };
}

/** Read-only Slack connector tools the bridge may use. */
export const SLACK_READ_TOOLS = [
  'mcp__claude_ai_Slack__slack_search_public_and_private',
  'mcp__claude_ai_Slack__slack_read_channel',
  'mcp__claude_ai_Slack__slack_read_thread',
  'mcp__claude_ai_Slack__slack_read_user_profile',
  'mcp__claude_ai_Slack__slack_search_users',
  'mcp__claude_ai_Slack__slack_get_reactions',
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

const threadTs = { type: ['string', 'null'], description: 'the thread_ts in its permalink when it is a reply in a thread, else null' };

/** The bridge's answer, as a JSON Schema (draft-07 keywords) for `--json-schema`. */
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
          text: { type: 'string', description: 'message text, at most 400 characters' },
          ts: { type: 'string', description: 'Slack message timestamp, e.g. 1731700000.123456' },
          permalink: { type: 'string', description: 'https permalink to the message' },
          threadTs,
          myReaction: { type: ['string', 'null'], description: 'the emoji I reacted with, else null' },
        },
        required: ['kind', 'channelId', 'channelName', 'author', 'text', 'ts', 'permalink'],
      },
    },
    mine: {
      type: 'array',
      maxItems: 100,
      description: 'my own recent messages in conversations that also have a mention or dm item',
      items: {
        type: 'object',
        properties: { channelId: { type: 'string' }, ts: { type: 'string' }, threadTs },
        required: ['channelId', 'ts'],
      },
    },
  },
  required: ['items'],
} as const;

/** What the bridge is asked. */
export function slackPrompt(userId: string, now: Date): string {
  const since = new Date(now.getTime() - 48 * 3_600_000).toISOString().slice(0, 10);
  // Slack search's `after` takes a Unix timestamp; the start of that day (UTC) covers everything listed.
  const sinceUnix = Date.parse(`${since}T00:00:00Z`) / 1000;
  const who = userId ? `My Slack user id is ${userId}.` : 'First call slack_read_user_profile with no arguments to learn my user id (MY_ID below).';
  const me = userId || 'MY_ID';
  return `You are a data fetcher for a dashboard. Read Slack with the tools provided and return JSON only.
${who}

Collect, using slack_search_public_and_private (results come back as markdown; extract the fields yourself):
1. kind "mention": messages that mention me (<@${me}>) posted on or after ${since}.
2. kind "dm": one item per direct message or group DM conversation with a message from someone else on or after ${since}:
   the newest message other people sent me there, whether or not I replied.
3. kind "saved": my saved items (search query "is:saved"), newest first, at most 15.
For every item set threadTs to the thread_ts in its permalink when it is a reply in a thread, else null.

Then report what's needed to tell which mentions and DMs I already handled. Report facts only.
4. "mine": my own messages since then. Search with "from:<@${me}>", after "${sinceUnix}", sort "timestamp",
   response_format "concise", include_context false, limit 20, and follow the cursor for at most 2 more pages.
   Keep only messages in conversations that also have a mention or dm item: channelId, ts, threadTs.
5. myReaction: call slack_get_reactions with the item's channel id and ts for each dm item with none of my step-4
   messages later in that DM, and each mention item with none of my step-4 messages later in its thread.
   Newest first, at most 15 calls; several at once is fine. If my user id is among a reaction's users, set
   myReaction to that emoji; otherwise, and for saved items, null.

Always do steps 4 and 5: without them every item looks unanswered.
Rules: do not post, react, or change anything. Skip messages I wrote myself (they only go in "mine"). Keep each
text under 400 characters. Use the permalink exactly as the tool gives it. If a search or call fails, return what
you have. At most 60 items, newest first.`;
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

interface RawItem {
  kind: SlackKind;
  channelId: string;
  channelName: string;
  author: string;
  text: string;
  ts: string;
  permalink: string;
  threadTs: string | null;
  myReaction: string | null;
}
interface Mine {
  channelId: string;
  ts: string;
  threadTs: string | null;
}

/** Whether you've dealt with a mention or DM: by the rule at the top. */
export function handledFor(item: Pick<RawItem, 'kind' | 'channelId' | 'ts' | 'threadTs' | 'myReaction'>, mine: readonly Mine[]): SlackItem['handled'] {
  if (item.kind === 'saved') return null;
  const replied = mine.some((m) => {
    if (m.channelId !== item.channelId || compareTs(m.ts, item.ts) <= 0) return false;
    if (item.kind === 'dm') return true;
    return m.threadTs !== null && m.threadTs === (item.threadTs ?? item.ts);
  });
  if (replied) return 'replied';
  return item.myReaction ? 'reacted' : null;
}

const str = (v: unknown, max = 500): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
const tsOk = (v: unknown): v is string => typeof v === 'string' && /^\d{9,11}(\.\d{1,6})?$/.test(v);

/** The bridge's answer as items, checked again here: anything malformed is dropped, links must be Slack's. */
export function slackItemsFrom(raw: unknown): SlackItem[] {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { items?: unknown; mine?: unknown };
  const mine: Mine[] = (Array.isArray(r.mine) ? r.mine : []).flatMap((m) => {
    const o = (m ?? {}) as Record<string, unknown>;
    return typeof o.channelId === 'string' && tsOk(o.ts) ? [{ channelId: o.channelId, ts: o.ts, threadTs: tsOk(o.threadTs) ? o.threadTs : null }] : [];
  });
  const out: SlackItem[] = [];
  for (const x of Array.isArray(r.items) ? r.items.slice(0, 60) : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    const kind = (['mention', 'dm', 'saved'] as const).find((k) => k === o.kind);
    const channelId = str(o.channelId, 40);
    const permalink = str(o.permalink, 500);
    if (!kind || !channelId || !tsOk(o.ts) || !permalink || !/^https:\/\/(?:[a-z0-9-]+\.)+slack\.com\//i.test(permalink)) continue;
    const item: RawItem = {
      kind,
      channelId,
      channelName: str(o.channelName, 100) ?? '',
      author: str(o.author, 100) ?? '',
      text: str(o.text, 400) ?? '',
      ts: o.ts,
      permalink,
      threadTs: tsOk(o.threadTs) ? o.threadTs : null,
      myReaction: str(o.myReaction, 60),
    };
    const id = `${kind}:${channelId}:${item.ts}`;
    if (out.some((i) => i.id === id)) continue;
    out.push({
      id,
      kind,
      channelId,
      channelName: item.channelName,
      author: item.author,
      text: cleanSlackText(item.text),
      at: new Date(Number.parseFloat(item.ts) * 1000).toISOString(),
      permalink,
      handled: handledFor(item, mine),
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Mentions and DMs you haven't dealt with: what lights the Slack tab and goes in the morning briefing. */
export function waitingOnYou(items: readonly SlackItem[]): SlackItem[] {
  return items.filter((i) => i.kind !== 'saved' && i.handled === null);
}
