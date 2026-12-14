// The work queues' runner: each project's queue, while it's on (`queue: true` in its environments.md),
// starts the agents of its work items marked ready as the environments it may use come free. Which item
// starts where is decided by shared/queue.ts, the same answer the page shows; this only acts on it. It
// looks again shortly after anything changes (an agent ends, an item is marked ready) and every half
// minute, since a checkout's uncommitted changes don't announce themselves. Each project's failed starts
// and recent starts are kept here, in memory.

import type { Repo, Session } from '../../shared/agents.ts';
import { projectOf, type Item } from '../../shared/items.ts';
import { planQueue, type ProjectQueueState, type QueueConfig, type QueueStart, type QueueState } from '../../shared/queue.ts';

/** A start that failed isn't tried again for this long, unless the item changes. */
const RETRY_MS = 10 * 60_000;
/** How many recent starts each project keeps. */
const RECENT = 10;

type Failure = ProjectQueueState['errors'][string];

export interface WorkQueueDeps {
  /** Each project's queue (on or off, and the places it may use), by project id. */
  queues: () => Readonly<Record<string, QueueConfig>>;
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
  /** By project id, then item id. */
  private errors = new Map<string, Record<string, Failure>>();
  private recent = new Map<string, QueueStart[]>();
  private running = false;
  private again = false;
  private kickTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly interval: ReturnType<typeof setInterval>;

  constructor(deps: WorkQueueDeps, everyMs = 30_000) {
    this.deps = deps;
    this.interval = setInterval(() => void this.tick(), everyMs);
    this.interval.unref?.();
  }

  /** Every project's queue: its switch and places, failed starts and recent starts. */
  get(): QueueState {
    const projects: QueueState['projects'] = {};
    for (const [projectId, q] of Object.entries(this.deps.queues())) {
      projects[projectId] = { projectId, on: q.on, places: q.places, errors: this.errors.get(projectId) ?? {}, recent: this.recent.get(projectId) ?? [] };
    }
    return { projects };
  }

  private anyOn(): boolean {
    return Object.values(this.deps.queues()).some((q) => q.on);
  }

  /** Something changed: look again in a moment (changes come in bursts). */
  kick(delayMs = 2000): void {
    if (!this.anyOn() || this.kickTimer) return;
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

  /** Starts what can start now, in every project whose queue is on. Returns the ids of the items it started. */
  async tick(): Promise<string[]> {
    if (!this.anyOn()) return [];
    if (this.running) {
      this.again = true;
      return [];
    }
    this.running = true;
    const started: string[] = [];
    try {
      const now = (this.deps.now ?? Date.now)();
      const changes = await this.deps.changes().catch(() => ({}));
      const items = this.deps.items();
      const plan = planQueue(items, this.deps.sessions(), this.deps.repos(), changes, this.deps.queues());
      for (const e of plan) {
        if (!e.start) continue;
        const projectId = projectOf(items, e.item)?.id;
        // Switched off while this one was starting the ones before it.
        if (!projectId || !this.deps.queues()[projectId]?.on) continue;
        // One that failed lately waits, unless it's been changed since (you fixed what was wrong, say).
        const failed = this.errors.get(projectId)?.[e.item.id];
        if (failed && now - Date.parse(failed.at) < RETRY_MS && failed.at >= e.item.updatedAt) continue;
        try {
          await this.deps.start(e.item, e.start.repoId, e.start.inPlace);
          started.push(e.item.id);
          this.setError(projectId, e.item.id, null);
          const at = new Date((this.deps.now ?? Date.now)()).toISOString();
          this.recent.set(projectId, [{ itemId: e.item.id, title: e.item.title, ...e.start, at }, ...(this.recent.get(projectId) ?? [])].slice(0, RECENT));
          this.deps.onChange(this.get());
        } catch (err) {
          this.deps.log?.(`The work queue couldn't start “${e.item.title}”`, err);
          this.setError(projectId, e.item.id, { at: new Date(now).toISOString(), message: (err as Error).message });
          this.deps.onChange(this.get());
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

  private setError(projectId: string, itemId: string, error: Failure | null): void {
    const errors = { ...(this.errors.get(projectId) ?? {}) };
    if (error) errors[itemId] = error;
    else delete errors[itemId];
    this.errors.set(projectId, errors);
  }
}
