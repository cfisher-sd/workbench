// The work queue's runner: while it's on (Settings → Agents, or the Queue panel on the Agents tab), it
// starts the agents of work items marked ready as their project's environments come free. Which item
// starts where is decided by shared/queue.ts, the same answer the page shows; this only acts on it. It
// looks again shortly after anything changes (an agent ends, an item is marked ready) and every half
// minute, since a checkout's uncommitted changes don't announce themselves.

import type { Repo, Session } from '../../shared/agents.ts';
import type { Item } from '../../shared/items.ts';
import { planQueue, type QueueState } from '../../shared/queue.ts';

/** A start that failed isn't tried again for this long, unless the item changes. */
const RETRY_MS = 10 * 60_000;

export interface WorkQueueDeps {
  enabled: () => boolean;
  items: () => readonly Item[];
  sessions: () => readonly Session[];
  repos: () => readonly Repo[];
  /** Each checkout's uncommitted changes, by id (null: couldn't tell). */
  changes: () => Promise<Record<string, number | null>>;
  /** Starts the item's agent there (and does what a start from the page does, like moving its ticket). */
  start: (item: Item, repoId: string, inPlace: boolean) => Promise<void>;
  onChange: (state: QueueState) => void;
  log?: (msg: string, err?: unknown) => void;
  now?: () => number;
}

export class WorkQueue {
  private readonly deps: WorkQueueDeps;
  private state: QueueState = { errors: {} };
  private running = false;
  private again = false;
  private kickTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly interval: ReturnType<typeof setInterval>;

  constructor(deps: WorkQueueDeps, everyMs = 30_000) {
    this.deps = deps;
    this.interval = setInterval(() => void this.tick(), everyMs);
    this.interval.unref?.();
  }

  get(): QueueState {
    return this.state;
  }

  /** Something changed: look again in a moment (changes come in bursts). */
  kick(delayMs = 2000): void {
    if (!this.deps.enabled() || this.kickTimer) return;
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      void this.tick();
    }, delayMs);
    this.kickTimer.unref?.();
  }

  close(): void {
    clearInterval(this.interval);
    if (this.kickTimer) clearTimeout(this.kickTimer);
  }

  /** Starts what can start now. Returns the ids of the items it started. */
  async tick(): Promise<string[]> {
    if (!this.deps.enabled()) return [];
    if (this.running) {
      this.again = true;
      return [];
    }
    this.running = true;
    const started: string[] = [];
    try {
      const now = (this.deps.now ?? Date.now)();
      const changes = await this.deps.changes().catch(() => ({}));
      const plan = planQueue(this.deps.items(), this.deps.sessions(), this.deps.repos(), changes);
      for (const e of plan) {
        if (!e.start || !this.deps.enabled()) continue;
        // One that failed lately waits, unless it's been changed since (you fixed what was wrong, say).
        const failed = this.state.errors[e.item.id];
        if (failed && now - Date.parse(failed.at) < RETRY_MS && failed.at >= e.item.updatedAt) continue;
        try {
          await this.deps.start(e.item, e.start.repoId, e.start.inPlace);
          started.push(e.item.id);
          if (failed) this.setError(e.item.id, null);
        } catch (err) {
          this.deps.log?.(`The work queue couldn't start “${e.item.title}”`, err);
          this.setError(e.item.id, { at: new Date(now).toISOString(), message: (err as Error).message });
        }
      }
    } finally {
      this.running = false;
    }
    if (this.again) {
      this.again = false;
      this.kick(0);
    }
    return started;
  }

  private setError(id: string, error: QueueState['errors'][string] | null): void {
    const errors = { ...this.state.errors };
    if (error) errors[id] = error;
    else delete errors[id];
    this.state = { ...this.state, errors };
    this.deps.onChange(this.state);
  }
}
