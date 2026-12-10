// Slack through the Claude bridge: a read-only headless Claude run every few minutes (only while turned
// on in Settings), and on Refresh. The last answer is kept, so a restart shows it at once.

import { emptySlackState, SLACK_READ_TOOLS, SLACK_SCHEMA, SLACK_WRITE_TOOLS, slackItemsFrom, slackPrompt, type SlackSettings, type SlackState } from '../../shared/slack.ts';
import { bridgeDetail, type ClaudeBridge } from './claudeBridge.ts';
import type { Db } from './db.ts';

const DOC = 'slack';

export class SlackService {
  private state: SlackState = emptySlackState();
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;
  private lastTry = 0;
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
    const doc = this.deps.db.getDoc(DOC) as Partial<SlackState> | null;
    if (doc && Array.isArray(doc.items)) {
      this.state = { ...this.state, items: doc.items, fetchedAt: doc.fetchedAt ?? null, detail: doc.detail ?? null };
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
    this.lastTry = this.now().getTime();
    this.set({ refreshing: true });
    try {
      const out = await this.deps.bridge.run({
        prompt: slackPrompt(s.userId, this.now()),
        schema: SLACK_SCHEMA,
        allowedTools: SLACK_READ_TOOLS,
        blockedTools: SLACK_WRITE_TOOLS,
        model: s.model,
      });
      const items = slackItemsFrom(out.value);
      this.set({ items, fetchedAt: this.now().toISOString(), refreshing: false, error: null, detail: bridgeDetail(out) });
      this.deps.db.setDoc(DOC, { items, fetchedAt: this.state.fetchedAt, detail: this.state.detail });
    } catch (err) {
      // The last list stays.
      this.set({ refreshing: false, error: (err as Error).message });
    }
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
