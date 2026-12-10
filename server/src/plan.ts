// Plan my day (see shared/plan.ts): a headless Claude run through the bridge, so there's no session or
// terminal to see or close; it ends when it answers. One at a time; the last plan is kept.

import { localDay, planFrom, planPrompt, planSources, PLAN_SCHEMA, ATLASSIAN_READ_TOOLS, ATLASSIAN_WRITE_TOOLS, emptyPlanState, type PlanInput, type PlanMark, type PlanState } from '../../shared/plan.ts';
import { SLACK_READ_TOOLS, SLACK_WRITE_TOOLS } from '../../shared/slack.ts';
import { bridgeDetail, type ClaudeBridge } from './claudeBridge.ts';
import type { Db } from './db.ts';

const DOC = 'plan';

export class PlanService {
  private state: PlanState = emptyPlanState();
  private inflight: Promise<void> | null = null;
  private readonly deps: {
    db: Db;
    bridge: ClaudeBridge;
    model: () => string;
    /** Fresher reviews and Slack first; a failure leaves the last lists. */
    freshen: () => Promise<void>;
    /** What it plans from, gathered after freshen. */
    input: (now: Date) => PlanInput;
    /** Tasks it suggests, as a proposed batch: its id, or null if none could be made. */
    propose: (summary: string, tasks: unknown[]) => Promise<string | null>;
    onChange: (s: PlanState) => void;
    now?: () => Date;
  };

  constructor(deps: PlanService['deps']) {
    this.deps = deps;
    const doc = deps.db.getDoc(DOC) as Partial<PlanState> | null;
    if (doc) this.state = { ...this.state, startedAt: doc.startedAt ?? null, finishedAt: doc.finishedAt ?? null, plan: doc.plan ?? null, error: doc.error ?? null, detail: doc.detail ?? null };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  get(): PlanState {
    return this.state;
  }

  /** Starts a plan unless one is running; resolves when it's done. */
  run(): Promise<void> {
    this.inflight ??= this.doRun().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doRun(): Promise<void> {
    this.set({ running: true, startedAt: this.now().toISOString(), error: null });
    try {
      await this.deps.freshen().catch(() => undefined);
      const now = this.now();
      const input = this.deps.input(now);
      const sources = planSources(input);
      const model = this.deps.model();
      const out = await this.deps.bridge.run({
        prompt: planPrompt(input, sources),
        schema: PLAN_SCHEMA,
        allowedTools: [...SLACK_READ_TOOLS, ...ATLASSIAN_READ_TOOLS],
        blockedTools: [...SLACK_WRITE_TOOLS, ...ATLASSIAN_WRITE_TOOLS],
        model,
        timeoutMs: 8 * 60_000,
      });
      const { newTasks, ...plan } = planFrom(out.value, sources, localDay(now));
      let proposalId: string | null = null;
      if (newTasks.length) proposalId = await this.deps.propose(`From your day plan, ${localDay(now)}`, newTasks).catch(() => null);
      this.set({ running: false, finishedAt: this.now().toISOString(), plan: { ...plan, proposalId }, error: null, detail: bridgeDetail(out) });
    } catch (err) {
      // The last plan stays.
      this.set({ running: false, finishedAt: this.now().toISOString(), error: (err as Error).message });
    }
    this.persist();
  }

  /** Marks an entry done or ignored, or clears it (null). False if the plan has no such entry. */
  mark(ref: string, mark: PlanMark | null): boolean {
    const plan = this.state.plan;
    if (!plan || !plan.attention.some((e) => e.source.ref === ref)) return false;
    const marks = { ...plan.marks };
    if (mark) marks[ref] = mark;
    else delete marks[ref];
    this.set({ plan: { ...plan, marks } });
    this.persist();
    return true;
  }

  private persist(): void {
    const { running: _running, ...keep } = this.state;
    this.deps.db.setDoc(DOC, keep);
  }

  private set(p: Partial<PlanState>): void {
    this.state = { ...this.state, ...p };
    this.deps.onChange(this.state);
  }
}
