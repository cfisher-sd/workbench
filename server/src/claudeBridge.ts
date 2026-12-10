// The Claude bridge: runs the installed `claude` headless, so a source can be read through the claude.ai
// connectors you already authorized (Slack), with no token of Workbench's own.
//
// Every run is locked down:
//  - `--permission-mode dontAsk`: only the tools in `--allowedTools` run; anything else is denied.
//  - `--disallowedTools` names the built-in file, shell and web tools and the connector's write tools,
//    so the model never sees them.
//  - It runs in Workbench's data folder: no repo or CLAUDE.md in reach.
//  - `--json-schema` forces a structured answer, which the caller checks again.
//  - `--no-session-persistence` keeps these runs out of `claude --resume`.

import { run, type Runner } from './exec.ts';

export const BLOCKED_BUILTINS = ['Bash', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'Agent'];

export interface BridgeJob {
  prompt: string;
  schema: object;
  allowedTools: string[];
  /** Connector tools to hide outright (writes), on top of the blocked built-ins. */
  blockedTools?: string[];
  model: string;
  timeoutMs?: number;
}

export interface BridgeOutcome {
  value: unknown;
  durationMs: number;
  costUsd: number | null;
  model: string;
}

export function bridgeArgs(job: BridgeJob): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--permission-mode',
    'dontAsk',
    '--no-session-persistence',
    '--model',
    job.model,
    '--json-schema',
    JSON.stringify(job.schema),
    '--disallowedTools',
    [...BLOCKED_BUILTINS, ...(job.blockedTools ?? [])].join(','),
    '--allowedTools',
    job.allowedTools.join(','),
  ];
}

/** The CLI's `--output-format json` answer: its structured output, or a readable error. */
export function parseBridgeOutput(stdout: string): { value: unknown; costUsd: number | null } {
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>;
  } catch {
    throw new Error(`claude returned no JSON result. Output: ${stdout.slice(0, 300) || '(empty)'}`);
  }
  if (r.type !== 'result') throw new Error('claude returned an unexpected result shape.');
  if (r.is_error === true) throw new Error(`The Claude run failed (${String(r.subtype)}): ${String(r.result ?? '').slice(0, 300)}`);
  if (r.structured_output === undefined) {
    const denied = Array.isArray(r.permission_denials) ? r.permission_denials.map((d) => (d as { tool_name?: string }).tool_name).join(', ') : '';
    throw new Error(denied ? `The connector tools were denied: ${denied}` : 'Claude didn’t return a structured answer.');
  }
  return { value: r.structured_output, costUsd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : null };
}

/** Claude Code's own environment variables: a claude started with them thinks it's inside another one. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_)/.test(k)) env[k] = v;
  return env;
}

export class ClaudeBridge {
  private readonly runner: Runner;
  private readonly cwd: string;
  private readonly bin: string;

  constructor(cwd: string, bin = 'claude', runner?: Runner) {
    this.cwd = cwd;
    this.bin = bin;
    this.runner = runner ?? ((cmd, args, opts) => run(cmd, args, { ...opts, env: cleanEnv() }));
  }

  async run(job: BridgeJob): Promise<BridgeOutcome> {
    const started = Date.now();
    const r = await this.runner(this.bin, bridgeArgs(job), { cwd: this.cwd, input: job.prompt, timeoutMs: job.timeoutMs ?? 5 * 60_000 });
    const durationMs = Date.now() - started;
    if (r.code === 127) throw new Error(`Couldn’t start claude: ${r.stderr.trim()}. Is Claude Code installed and on the PATH?`);
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(`claude exited ${r.code}: ${r.stderr.trim().slice(-300)}`);
    const { value, costUsd } = parseBridgeOutput(r.stdout);
    return { value, durationMs, costUsd, model: job.model };
  }
}

/** "haiku · 41.2s · $0.031" */
export function bridgeDetail(o: Pick<BridgeOutcome, 'durationMs' | 'model' | 'costUsd'>): string {
  return `${o.model} · ${(o.durationMs / 1000).toFixed(1)}s${o.costUsd !== null ? ` · $${o.costUsd.toFixed(3)}` : ''}`;
}
