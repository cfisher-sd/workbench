// What a session's terminal runs: a launcher script Workbench writes to its data folder
// (sessions/<id>/open.sh), which cds into the worktree and starts Claude Code, or resumes it when the
// conversation already exists. Claude Code also gets a settings file of hooks that tell Workbench when a
// turn starts, when it needs you, and when it's done. You can run open.sh from any terminal yourself.

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PermissionMode, Session } from '../../shared/agents.ts';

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
  return { hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [e === 'PostToolUse' ? { matcher: '*', ...hook(e) } : hook(e)]])) };
}

/** The launcher: cd into the worktree, then resume the conversation if Claude Code has it, else start it. */
export function launcherScript(session: Pick<Session, 'id' | 'claudeId' | 'title' | 'worktree'>, files: { prompt: string; settings: string }, mode: PermissionMode, claudeBin = 'claude'): string {
  const common = `--settings ${sq(files.settings)}${mode === 'default' ? '' : ` --permission-mode ${sq(mode)}`}`;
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
    `  exec ${bin} --session-id ${sq(session.claudeId)} --name ${sq(session.title)} ${common} "$(cat ${sq(files.prompt)})"`,
    'fi',
    '',
  ].join('\n');
}

/** Writes the session's prompt, hook settings and launcher, and returns the launcher's path. */
export function writeLauncher(opts: { dataDir: string; session: Session; mode: PermissionMode; port: number; token: string; claudeBin?: string }): string {
  const dir = path.join(opts.dataDir, 'sessions', opts.session.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = { prompt: path.join(dir, 'prompt.txt'), settings: path.join(dir, 'claude-settings.json') };
  writeFileSync(files.prompt, opts.session.prompt, { mode: 0o600 });
  writeFileSync(files.settings, JSON.stringify(hookSettings(opts.port, opts.session.id, opts.token), null, 2), { mode: 0o600 });
  const script = path.join(dir, 'open.sh');
  writeFileSync(script, launcherScript(opts.session, files, opts.mode, opts.claudeBin));
  chmodSync(script, 0o700);
  return script;
}
