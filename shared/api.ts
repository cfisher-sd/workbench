import type { Session } from './agents.ts';
import type { PlanState } from './plan.ts';
import type { WrapUp } from './wrapup.ts';
import type { PrReview } from './prReview.ts';
import type { Proposal } from './proposals.ts';
import type { ReviewState } from './reviews.ts';
import type { SlackState } from './slack.ts';
import type { CalendarState } from './calendar.ts';
import type { Item } from './items.ts';
import type { JiraState } from './jira.ts';
import type { Lights } from './lights.ts';
import type { AlertState, MeetingWarning } from './meetings.ts';
import type { Settings } from './settings.ts';

/** What GET /api/health answers. */
export interface Health {
  ok: true;
  version: string;
  port: number;
  dataDir: string;
  /** Where projects, initiatives and threads live as folders. */
  projectsDir: string;
  /** Started by its LaunchAgent, so Restart works. */
  launchd: boolean;
  startedAt: string;
}

/** Messages on the /api/events stream. */
import type { QueueState } from './queue.ts';

export type LiveEvent =
  | { type: 'lights'; lights: Lights }
  | { type: 'settings'; settings: Settings }
  | { type: 'items'; items: Item[] }
  | { type: 'jira'; jira: JiraState }
  | { type: 'agents'; sessions: Session[] }
  | { type: 'reviews'; reviews: ReviewState }
  | { type: 'slack'; slack: SlackState }
  | { type: 'proposals'; proposals: Proposal[] }
  | { type: 'plan'; plan: PlanState }
  | { type: 'wrapups'; wrapups: WrapUp[] }
  | { type: 'prReviews'; reviews: PrReview[] }
  | { type: 'calendar'; calendar: CalendarState }
  | { type: 'alerts'; alerts: AlertState }
  /** A ticket's clarifications changed (one recorded, or posted to Jira): read them again. */
  | { type: 'clarifications'; ticket: string }
  /** A project's work queue changed: switched, or a start made or failed. */
  | { type: 'queue'; queue: QueueState }
  /** A warning just fired (or a test): pages show its banner even if their clock disagrees. */
  | { type: 'meetingWarning'; warning: MeetingWarning };
