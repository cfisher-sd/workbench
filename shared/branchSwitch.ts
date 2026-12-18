// A checkout's branch switched by hand (outside Workbench): what happens to the agent holding it and to
// its running server, and the one prompt on its card that says so. Pure parts: the decisions and words.

import type { Activity } from './agents.ts';

/** Who started a server (see ServerProcess.by). */
type By = 'workbench' | 'rider' | 'other';

/**
 * What a switch does to the agent working in the checkout: nothing when it stays on the checkout's own
 * branch (nothing to compare) or the checkout is now on its branch; released when its Claude is closed;
 * Claude closed (conversation saved) and released when its turn has ended; only a warning while it's
 * working or waiting on you, since closing it then would cut it off mid-turn.
 */
export type AgentOnSwitch = 'none' | 'release' | 'close-and-release' | 'warn';

export function agentOnSwitch(a: { stays: boolean; branch: string; to: string; claudeOpen: boolean; activity: Activity | null }): AgentOnSwitch {
  if (a.stays || a.branch === a.to) return 'none';
  if (!a.claudeOpen) return 'release';
  return a.activity === 'working' || a.activity === 'needs-you' ? 'warn' : 'close-and-release';
}

/**
 * The agent's part of the prompt: `released` (its Claude was closed), `closed-and-released` (it was
 * idle), `busy` (still there, mid-turn: Park it or Switch back), `park-when-done` (Park it pressed:
 * parked when its turn ends). `files`: uncommitted files that came along with the switch.
 */
export interface SwitchAgent {
  sessionId: string;
  name: string;
  outcome: 'released' | 'closed-and-released' | 'busy' | 'park-when-done';
  files: string[];
}

/** The server's part: running when you switched, so still on the old branch's code. `answer`: what you said. */
export interface SwitchServer {
  by: By;
  answer: 'restart' | 'leave' | null;
}

/** One prompt on a checkout's card about a switch made by hand, until you answer it, dismiss it or switch back. */
export interface BranchSwitch {
  at: string;
  from: string;
  to: string;
  server: SwitchServer | null;
  agent: SwitchAgent | null;
  /** A parked agent whose branch you switched onto: offered Move it back in here. */
  moveBack: { sessionId: string; name: string } | null;
}

/**
 * The server's part of a switch: asked about when one is running on code other than what's checked out
 * now (`code`: the branch it was started on, or null if that isn't known, taken as where it was).
 */
export function serverOnSwitch(server: { by: By } | null, code: string | null, from: string, to: string): SwitchServer | null {
  if (!server || (code ?? from) === to) return null;
  return { by: server.by, answer: null };
}

/** The branch whose code a running server runs, when that isn't what the checkout is on now; else null. */
export function staleCode(code: string | null, on: string | null): string | null {
  return code !== null && on !== null && code !== on ? code : null;
}

/** What a switch's answer can be (POST /api/environments/:id/switch). */
export const SWITCH_ANSWERS = ['restart', 'leave', 'park', 'switch-back', 'dismiss'] as const;
export type SwitchAnswer = (typeof SWITCH_ANSWERS)[number];

/**
 * A switch arriving while a prompt is up: switching back to where the prompt started clears it (null);
 * else the prompt is about the whole move, from where it started to here.
 */
export function nextSwitch(prev: Pick<BranchSwitch, 'from'> | null, from: string, to: string): { from: string; to: string } | null {
  if (prev && prev.from === to) return null;
  return { from: prev?.from ?? from, to };
}

/** The note left on an agent the switch released, naming any uncommitted files that came along. */
export function leftNote(checkout: string, to: string, files: readonly string[]): string {
  const base = `Left ${checkout}: you switched it to ${to}.`;
  if (files.length === 0) return base;
  const named = files.slice(0, 5).join(', ') + (files.length > 5 ? `, and ${files.length - 5} more` : '');
  return `${base} ${files.length} uncommitted file${files.length === 1 ? '' : 's'} came along with the switch (${named}); they’re in ${checkout}’s lingering changes.`;
}

/** Where a server was started, for "restart it in Rider". */
export function startedIn(by: By): string {
  return by === 'rider' ? 'Rider' : 'wherever it was started';
}

/** The server's line in the prompt. */
export function serverLine(s: SwitchServer, from: string, to: string): string {
  if (s.answer === 'restart') return `Server: restarting on ${to}.`;
  if (s.answer === 'leave') return `Server: left running ${from}’s code.`;
  if (s.by === 'workbench') return `Server: still running ${from}’s code.`;
  return `Server: still running ${from}’s code. It was started ${s.by === 'rider' ? 'in Rider' : 'outside Workbench'}: restart it in ${startedIn(s.by)}.`;
}

/** The agent's line in the prompt. */
export function agentLine(a: SwitchAgent, checkout: string): string {
  const came = a.files.length > 0 ? ` ${a.files.length} uncommitted file${a.files.length === 1 ? '' : 's'} came along.` : '';
  switch (a.outcome) {
    case 'released':
      return `${a.name}’s agent: its Claude was closed, so it’s parked.${came}`;
    case 'closed-and-released':
      return `${a.name}’s agent: was idle, so it’s parked (conversation saved).${came}`;
    case 'busy':
      return `${a.name}’s agent is still working in ${checkout}, now on your branch: it may edit and commit there.${came}`;
    case 'park-when-done':
      return `${a.name}’s agent: parked when its turn ends.${came}`;
  }
}

/** The prompt's headline. */
export function switchHeadline(checkout: string, sw: Pick<BranchSwitch, 'from' | 'to'>): string {
  return `You switched ${checkout} from ${sw.from} to ${sw.to}.`;
}

/** The desktop notification's text: the headline's detail, one line per part. */
export function switchNotice(checkout: string, sw: BranchSwitch): { title: string; body: string } {
  const lines = [sw.agent ? agentLine(sw.agent, checkout) : '', sw.server ? serverLine(sw.server, sw.from, sw.to) : '', sw.moveBack ? `${sw.moveBack.name}’s agent is parked on ${sw.to}: move it back in?` : ''].filter(Boolean);
  return { title: switchHeadline(checkout, sw), body: lines.join(' ') };
}

/** Whether the prompt has anything to say: a switch with no server, agent or parked agent involved shows nothing. */
export function worthAsking(sw: Pick<BranchSwitch, 'server' | 'agent' | 'moveBack'>): boolean {
  return sw.server !== null || sw.agent !== null || sw.moveBack !== null;
}
