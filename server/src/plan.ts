// Plan my day (see shared/plan.ts): a headless Claude run through the bridge, so there's no session or
// terminal to see or close; it ends when it answers. One at a time; the last plan is kept.

import { localDay, planFrom, planPrompt, planSources, PLAN_SCHEMA, ATLASSIAN_READ_TOOLS, ATLASSIAN_WRITE_TOOLS, emptyPlanState, splitOldSlack, taggedEntry, TAGGABLE, type PlanEntry, type PlanInput, type PlanMark, type PlanState, type TodayTag } from '../../shared/plan.ts';
import { withoutPart } from '../../shared/planScore.ts';
import { SLACK_READ_TOOLS, SLACK_WRITE_TOOLS } from '../../shared/slack.ts';
import { bridgeDetail, type ClaudeBridge } from './claudeBridge.ts';
import type { Db } from './db.ts';

const DOC = 'plan';

export class PlanError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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
    if (doc) this.state = { ...this.state, startedAt: doc.startedAt ?? null, finishedAt: doc.finishedAt ?? null, plan: doc.plan ? splitOldSlack(doc.plan) : null, error: doc.error ?? null, detail: doc.detail ?? null, tags: Array.isArray(doc.tags) ? doc.tags : [] };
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
      const input = { ...this.deps.input(now), tags: this.state.tags };
      const sources = planSources(input);
      // A tag on something that's gone (done, answered, no longer yours) goes too.
      const tags = this.state.tags.filter((t) => sources.some((s) => s.ref === t.ref));
      input.tags = tags;
      const model = this.deps.model();
      const out = await this.deps.bridge.run({
        prompt: planPrompt(input, sources),
        schema: PLAN_SCHEMA,
        allowedTools: [...SLACK_READ_TOOLS, ...ATLASSIAN_READ_TOOLS],
        blockedTools: [...SLACK_WRITE_TOOLS, ...ATLASSIAN_WRITE_TOOLS],
        model,
        timeoutMs: 8 * 60_000,
      });
      const { newTasks, ...plan } = planFrom(out.value, sources, localDay(now), tags);
      let proposalId: string | null = null;
      if (newTasks.length) proposalId = await this.deps.propose(`From your day plan, ${localDay(now)}`, newTasks).catch(() => null);
      this.set({ running: false, finishedAt: this.now().toISOString(), plan: { ...plan, proposalId }, error: null, detail: bridgeDetail(out), tags: this.state.tags.filter((t) => sources.some((s) => s.ref === t.ref)) });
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
    // Done with it: its tag has done its job (the entry stays, marked).
    const tags = mark === 'done' ? this.state.tags.filter((t) => t.ref !== ref) : this.state.tags;
    this.set({ plan: { ...plan, marks }, tags });
    this.persist();
    return true;
  }

  /**
   * Tags something for today. Today's plan gets it at once, scored, with no Claude run; the next plan
   * must include it. Only what the plan can show can be tagged.
   */
  tag(ref: string): PlanState {
    if (!TAGGABLE.test(ref)) throw new PlanError(400, 'Only tasks, Jira tickets, Slack messages and review requests can be tagged.');
    if (this.state.tags.some((t) => t.ref === ref)) return this.state;
    const now = this.now();
    const day = localDay(now);
    const tag: TodayTag = { ref, day };
    const tags = [...this.state.tags, tag];
    const source = planSources({ ...this.deps.input(now), tags }).find((s) => s.ref === ref);
    if (!source) throw new PlanError(404, 'That isn’t something on your plate now: a done task, a ticket that isn’t yours, an answered message or a review no longer asked of you.');
    let plan = this.state.plan;
    if (plan && plan.day === day) {
      const has = plan.attention.some((e) => e.source.ref === ref);
      const attention: PlanEntry[] = has ? plan.attention.map((e) => (e.source.ref === ref ? { ...e, tagged: day, score: source.score } : e)) : [...plan.attention, taggedEntry(source, tag)];
      attention.sort((a, b) => (b.score?.total ?? 0) - (a.score?.total ?? 0));
      plan = { ...plan, attention };
    }
    this.set({ tags, plan });
    this.persist();
    return this.state;
  }

  /** Untags it. An entry that was there only because of the tag leaves the plan; others lose the tag's points. */
  untag(ref: string): PlanState {
    const tags = this.state.tags.filter((t) => t.ref !== ref);
    let plan = this.state.plan;
    if (plan) {
      const attention = plan.attention
        .filter((e) => !(e.source.ref === ref && e.added))
        .map((e) => (e.source.ref === ref ? { ...e, tagged: undefined, score: e.score && withoutPart(e.score, 'you tagged it') } : e));
      attention.sort((a, b) => (b.score?.total ?? 0) - (a.score?.total ?? 0));
      plan = { ...plan, attention };
    }
    this.set({ tags, plan });
    this.persist();
    return this.state;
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
