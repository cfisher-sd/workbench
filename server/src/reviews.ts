// Review requests: polled from GitHub every 10 minutes while Workbench runs, and on demand.

import { emptyReviewState, type ReviewState } from '../../shared/reviews.ts';
import type { GitHub } from './github.ts';

export class ReviewService {
  private state: ReviewState = emptyReviewState();
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;
  private readonly deps: { github: GitHub; onChange: (s: ReviewState) => void; now?: () => Date };

  constructor(deps: ReviewService['deps']) {
    this.deps = deps;
  }

  get(): ReviewState {
    return this.state;
  }

  refresh(): Promise<void> {
    this.inflight ??= this.doRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doRefresh(): Promise<void> {
    this.set({ refreshing: true });
    try {
      const items = await this.deps.github.reviewRequests();
      this.set({ items, fetchedAt: (this.deps.now?.() ?? new Date()).toISOString(), refreshing: false, error: null });
    } catch (err) {
      // The last list stays.
      this.set({ refreshing: false, error: (err as Error).message });
    }
  }

  private set(p: Partial<ReviewState>): void {
    this.state = { ...this.state, ...p };
    this.deps.onChange(this.state);
  }

  start(everyMs = 10 * 60_000): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
