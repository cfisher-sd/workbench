// Slack through the Claude bridge: read-only headless Claude runs every half hour or so (only while turned
// on in Settings), and on Refresh. Each refresh is two runs at once: one lists mentions, DMs and saved
// items; the other lists what you wrote, so Workbench can tell what you already answered. The last answer
// is kept, so a restart shows it at once.

import { appSendersFrom, emptySlackState, MINE_SCHEMA, mineFrom, minePrompt, SLACK_READ_TOOLS, SLACK_SCHEMA, SLACK_WRITE_TOOLS, slackItemsFrom, slackPrompt, type SlackRef, type SlackSettings, type SlackState } from '../../shared/slack.ts';
import { bridgeDetail, type BridgeOutcome, type ClaudeBridge } from './claudeBridge.ts';
import type { Db } from './db.ts';

const DOC = 'slack';
const DONE_DAYS = 7;

export class SlackService {
  private state: SlackState = emptySlackState();
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;
  private lastTry = 0;
  /** What you wrote, from the last good read: so Done and a failed second run don't lose "replied". */
  private mine: SlackRef[] | null = null;
  private raw: unknown = null;
  /** Senders learned to be apps, newest last: left out of the searches. */
  private apps: string[] = [];
  private readonly deps: {
    db: Db;
    bridge: ClaudeBridge;
    settings: () => SlackSettings;
    /** Keeps the user id Test learned, so each refresh skips the lookup. */
    saveUserId: (id: string) => Promise<void>;
    onChange: (s: SlackState) => void;
    now?: () => Date;
  };

  constructor(deps: SlackService['deps']) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  load(): void {
    const doc = this.deps.db.getDoc(DOC) as (Partial<SlackState> & { raw?: unknown; mine?: SlackRef[] | null }) | null;
    if (doc && Array.isArray(doc.items)) {
      this.raw = doc.raw ?? null;
      this.mine = Array.isArray(doc.mine) ? doc.mine : null;
      this.apps = Array.isArray((doc as { apps?: unknown }).apps) ? ((doc as { apps: unknown[] }).apps.filter((a) => typeof a === 'string') as string[]) : [];
      this.state = { ...this.state, items: doc.items, fetchedAt: doc.fetchedAt ?? null, detail: doc.detail ?? null, done: Array.isArray(doc.done) ? doc.done : [] };
    }
  }

  get(): SlackState {
    return this.state;
  }

  refresh(): Promise<void> {
    this.inflight ??= this.doRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doRefresh(): Promise<void> {
    const s = this.deps.settings();
    const now = this.now();
    this.lastTry = now.getTime();
    this.set({ refreshing: true });
    const common = { allowedTools: SLACK_READ_TOOLS, blockedTools: SLACK_WRITE_TOOLS, model: s.model };
    const [list, mine] = await Promise.allSettled([
      this.deps.bridge.run({ ...common, prompt: slackPrompt(s.userId, now, this.apps), schema: SLACK_SCHEMA }),
      this.deps.bridge.run({ ...common, prompt: minePrompt(s.userId, now), schema: MINE_SCHEMA, timeoutMs: 3 * 60_000 }),
    ]);
    if (list.status === 'rejected') {
      // The last list stays.
      this.set({ refreshing: false, error: (list.reason as Error).message });
      return;
    }
    this.raw = list.value.value;
    this.apps = [...new Set([...this.apps, ...appSendersFrom(this.raw)])].slice(-40);
    // A failed second run keeps what the last one found: those replies still count.
    this.mine = mine.status === 'fulfilled' ? mineFrom(mine.value.value) : this.mine;
    const runs: BridgeOutcome[] = [list.value, ...(mine.status === 'fulfilled' ? [mine.value] : [])];
    const cost = runs.every((r) => r.costUsd === null) ? null : runs.reduce((t, r) => t + (r.costUsd ?? 0), 0);
    const detail = bridgeDetail({ model: s.model, durationMs: Math.max(...runs.map((r) => r.durationMs)), costUsd: cost });
    this.set({
      fetchedAt: now.toISOString(),
      refreshing: false,
      error: mine.status === 'rejected' ? `Couldn’t check what you already answered: ${(mine.reason as Error).message}` : null,
      detail,
    });
    this.rebuild();
  }

  /** Marks a mention or DM Done (or not): for one you answered with an emoji, in person, or elsewhere. */
  setDone(id: string, done: boolean): SlackState {
    if (!this.state.items.some((i) => i.id === id && i.kind !== 'saved')) throw new Error('No such Slack item.');
    const cutoff = this.now().getTime() - DONE_DAYS * 86_400_000;
    const kept = this.state.done.filter((d) => d.id !== id && Date.parse(d.at) >= cutoff);
    this.state = { ...this.state, done: done ? [...kept, { id, at: this.now().toISOString() }] : kept };
    this.rebuild();
    return this.state;
  }

  private rebuild(): void {
    const s = this.deps.settings();
    if (this.raw === null) return this.save(this.state.items);
    const items = slackItemsFrom(this.raw, this.mine, { userId: s.userId, done: new Set(this.state.done.map((d) => d.id)) });
    this.save(items);
  }

  private save(items: SlackState['items']): void {
    this.set({ items });
    this.deps.db.setDoc(DOC, { items, fetchedAt: this.state.fetchedAt, detail: this.state.detail, done: this.state.done, raw: this.raw, mine: this.mine, apps: this.apps });
  }

  /** One small profile read: checks the connector works, and learns your user id. */
  async test(): Promise<string> {
    const s = this.deps.settings();
    const out = await this.deps.bridge.run({
      prompt: 'Call slack_read_user_profile once with no arguments. Return toolAvailable=true with my user id and display name if it worked, toolAvailable=false otherwise.',
      schema: { type: 'object', properties: { toolAvailable: { type: 'boolean' }, userId: { type: 'string' }, displayName: { type: 'string' } }, required: ['toolAvailable'] },
      allowedTools: ['mcp__claude_ai_Slack__slack_read_user_profile'],
      blockedTools: SLACK_WRITE_TOOLS,
      model: s.model,
      timeoutMs: 120_000,
    });
    const v = (out.value ?? {}) as { toolAvailable?: unknown; userId?: unknown; displayName?: unknown };
    if (v.toolAvailable !== true) throw new Error('Claude couldn’t use the Slack connector. Check that Slack is connected at claude.ai → Settings → Connectors.');
    if (typeof v.userId === 'string' && /^[UW][A-Z0-9]{2,20}$/.test(v.userId) && v.userId !== s.userId) await this.deps.saveUserId(v.userId);
    return `Slack works: signed in as ${typeof v.displayName === 'string' ? v.displayName : 'you'} · ${bridgeDetail(out)}`;
  }

  /**
   * Posts your reply in a thread: a run whose only tool is Slack's send, told to post the text as given.
   * Only ever from a button you pressed (a wrap-up). Answers with the message's link.
   */
  async reply(channelId: string, threadTs: string, text: string): Promise<string> {
    if (!/^[CDGZ][A-Z0-9]{2,20}$/.test(channelId) || !/^\d{9,11}\.\d{1,6}$/.test(threadTs)) throw new Error('That isn’t a Slack thread Workbench can reply to.');
    const message = text.trim();
    if (!message || message.length > 4000) throw new Error('The reply must be 1–4000 characters.');
    const send = 'mcp__claude_ai_Slack__slack_send_message';
    const out = await this.deps.bridge.run({
      prompt: [
        'Call slack_send_message exactly once, with these arguments and nothing else changed:',
        JSON.stringify({ channel_id: channelId, thread_ts: threadTs, message }),
        'Post the message exactly as given: do not edit, shorten, translate or add to it. Then return sent=true and the',
        'message link it gives back. If the call fails, return sent=false and the error. Use no other tool.',
      ].join('\n'),
      schema: { type: 'object', properties: { sent: { type: 'boolean' }, link: { type: 'string' }, error: { type: 'string' } }, required: ['sent'] },
      allowedTools: [send],
      blockedTools: SLACK_WRITE_TOOLS.filter((t) => t !== send),
      model: this.deps.settings().model,
      timeoutMs: 120_000,
    });
    const v = (out.value ?? {}) as { sent?: unknown; link?: unknown; error?: unknown };
    if (v.sent !== true) throw new Error(`Slack didn’t take the reply${typeof v.error === 'string' && v.error ? `: ${v.error.slice(0, 200)}` : '.'}`);
    return typeof v.link === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)+slack\.com\//i.test(v.link) ? v.link : '';
  }

  private set(p: Partial<SlackState>): void {
    this.state = { ...this.state, ...p };
    this.deps.onChange(this.state);
  }

  /** Checks every minute whether a refresh is due: on, and the interval passed since the last try. */
  start(): void {
    const tick = () => {
      const s = this.deps.settings();
      const last = Math.max(this.lastTry, this.state.fetchedAt ? Date.parse(this.state.fetchedAt) : 0);
      if (s.enabled && this.now().getTime() - last >= s.everyMinutes * 60_000) void this.refresh();
    };
    tick();
    this.timer = setInterval(tick, 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
