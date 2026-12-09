import type { Lights } from './lights.ts';
import type { Settings } from './settings.ts';

/** What GET /api/health answers. */
export interface Health {
  ok: true;
  version: string;
  port: number;
  dataDir: string;
  /** Started by its LaunchAgent, so Restart works. */
  launchd: boolean;
  startedAt: string;
}

/** Messages on the /api/events stream. */
export type LiveEvent = { type: 'lights'; lights: Lights } | { type: 'settings'; settings: Settings };
