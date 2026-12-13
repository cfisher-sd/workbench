// What a session's terminal runs: a launcher script Workbench writes to its data folder
// (sessions/<id>/open.sh), which cds into the worktree and starts Claude Code, or resumes it when the
// conversation already exists. Claude Code also gets a settings file of hooks that tell Workbench when a
// turn starts, when it needs you, and when it's done, and the Workbench connector (mcp.json, see mcp.ts).
// You can run open.sh from any terminal yourself.

import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PermissionMode, Session } from '../../shared/agents.ts';
import { ASK_TOOLS, READ_TOOLS, SERVER_NAME, toolId } from './mcp.ts';

/** A string as one single-quoted shell word. */
export function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The hook events Workbench listens to, and what each means for the session. */
export const HOOK_EVENTS = ['UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/**
 * Claude Code settings with a command hook per event. Each runs curl, which posts the event's JSON (on
 * the hook's stdin) to Workbench with the session's token. Command hooks, not http ones: Claude Code
 * sends http hooks through its sandbox's proxy. `|| true` so Workbench being down never blocks Claude.
 */
export function hookSettings(port: number, sessionId: string, token: string): object {
  const hook = (event: HookEvent) => ({
    hooks: [
      {
        type: 'command',
        command: [
          'curl -s -m 5 -o /dev/null -X POST',
          `-H ${sq(`Host: localhost:${port}`)}`,
          `-H ${sq(`Origin: http://localhost:${port}`)}`,
          `-H 'Content-Type: application/json'`,
          `-H ${sq(`X-Workbench-Token: ${token}`)}`,
          '--data-binary @-',
          sq(`http://127.0.0.1:${port}/api/agents/hooks/${sessionId}/${event}`),
          '|| true',
        ].join(' '),
      },
    ],
  });
  return {
    hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [e === 'PostToolUse' ? { matcher: '*', ...hook(e) } : hook(e)]])),
    // The Workbench connector: reading and proposing need no prompt; starting an agent always asks.
    permissions: { allow: READ_TOOLS.map(toolId), ask: ASK_TOOLS.map(toolId) },
  };
}

/** The Workbench connector for Claude Code's `--mcp-config`: the shim, run by this Node, with the session's token. */
export function mcpConfig(opts: { node: string; shim: string; port: number; sessionId: string; token: string }): object {
  return {
    mcpServers: {
      [SERVER_NAME]: {
        type: 'stdio',
        command: opts.node,
        args: [opts.shim],
        env: { WORKBENCH_PORT: String(opts.port), WORKBENCH_SESSION: opts.sessionId, WORKBENCH_TOKEN: opts.token },
      },
    },
  };
}

/** The launcher: cd into the worktree, then resume the conversation if Claude Code has it, else start it. */
export function launcherScript(session: Pick<Session, 'id' | 'claudeId' | 'title' | 'worktree'> & Partial<Pick<Session, 'kind' | 'dirs'>>, files: { prompt: string; settings: string; mcp?: string; system?: string }, mode: PermissionMode, claudeBin = 'claude'): string {
  // A chat's other folders (an agent's dirs are its sparse folders, already in its worktree).
  const extra = session.kind === 'chat' ? (session.dirs ?? []).map((d) => ` --add-dir ${sq(d)}`).join('') : '';
  const common = `--settings ${sq(files.settings)}${extra}${files.mcp ? ` --mcp-config ${sq(files.mcp)}` : ''}${files.system ? ` --append-system-prompt "$(cat ${sq(files.system)})"` : ''}${mode === 'default' ? '' : ` --permission-mode ${sq(mode)}`}`;
  const bin = sq(claudeBin);
  return [
    '#!/bin/zsh',
    `# Workbench session: ${session.title.replace(/\n/g, ' ')}`,
    'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    `cd -- ${sq(session.worktree)} || { echo "The worktree is gone."; exit 1; }`,
    `export WORKBENCH_SESSION=${sq(session.id)}`,
    `if [ -n "$(find "$HOME/.claude/projects" -maxdepth 2 -name ${sq(`${session.claudeId}.jsonl`)} -print -quit 2>/dev/null)" ]; then`,
    `  exec ${bin} --resume ${sq(session.claudeId)} ${common}`,
    'else',
    // `--` ends the options: --mcp-config takes several files and would read the prompt as one.
    `  exec ${bin} --session-id ${sq(session.claudeId)} --name ${sq(session.title)} ${common} -- "$(cat ${sq(files.prompt)})"`,
    'fi',
    '',
  ].join('\n');
}

/** Writes the session's prompt, hook settings and launcher, and returns the launcher's path. */
export function writeLauncher(opts: { dataDir: string; session: Session; mode: PermissionMode; port: number; token: string; claudeBin?: string; system?: string | null }): string {
  const dir = path.join(opts.dataDir, 'sessions', opts.session.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const system = path.join(dir, 'system.txt');
  const files = { prompt: path.join(dir, 'prompt.txt'), settings: path.join(dir, 'claude-settings.json'), mcp: path.join(dir, 'mcp.json'), ...(opts.system ? { system } : {}) };
  writeFileSync(files.prompt, opts.session.prompt, { mode: 0o600 });
  // Standing rules, given afresh each start (a chat about a folder item): or none, and no stale file.
  if (opts.system) writeFileSync(system, opts.system, { mode: 0o600 });
  else rmSync(system, { force: true });
  writeFileSync(files.settings, JSON.stringify(hookSettings(opts.port, opts.session.id, opts.token), null, 2), { mode: 0o600 });
  const shim = fileURLToPath(new URL('./mcpShim.ts', import.meta.url));
  writeFileSync(files.mcp, JSON.stringify(mcpConfig({ node: process.execPath, shim, port: opts.port, sessionId: opts.session.id, token: opts.token }), null, 2), { mode: 0o600 });
  const script = path.join(dir, 'open.sh');
  writeFileSync(script, launcherScript(opts.session, files, opts.mode, opts.claudeBin));
  chmodSync(script, 0o700);
  return script;
}
