// Opening a Unity project in the editor version it asks for, or bringing it forward if it's already open.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { unityAppPath, unityVersionOf } from '../../shared/agents.ts';
import { run } from './exec.ts';

export type UnityOpener = (projectDir: string) => Promise<{ version: string; already: boolean }>;
/** Opens a solution (the server's) in an IDE; answers which app. */
export type SolutionOpener = (file: string) => Promise<string>;

/** In Rider if it's installed (if that solution is already open there, its window comes forward), else the default app. */
export const openSolution: SolutionOpener = async (file) => {
  if (!existsSync(file)) throw new Error(`There's no ${file}.`);
  const rider = '/Applications/Rider.app';
  const r = await run('open', existsSync(rider) ? ['-a', rider, file] : [file], { timeoutMs: 15000 });
  if (r.code !== 0) throw new Error(`Couldn't open ${path.basename(file)}: ${(r.stderr || r.stdout).trim()}`);
  return existsSync(rider) ? 'Rider' : 'its default app';
};

/** The pid of the editor that has the project open, from `Library/EditorInstance.json`, if it's still running. */
export async function runningEditor(projectDir: string): Promise<number | null> {
  let pid: number;
  try {
    pid = Number(JSON.parse(readFileSync(path.join(projectDir, 'Library', 'EditorInstance.json'), 'utf8')).process_id);
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  // The file outlives the editor, and pids get reused: check it's still a Unity.
  const r = await run('ps', ['-p', String(pid), '-o', 'comm='], { timeoutMs: 5000 });
  return r.code === 0 && /Unity/.test(r.stdout) ? pid : null;
}

export const openUnity: UnityOpener = async (projectDir) => {
  let version: string | null = null;
  try {
    version = unityVersionOf(readFileSync(path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8'));
  } catch {
    // Said below.
  }
  if (!version) throw new Error(`${projectDir} doesn't look like a Unity project (no ProjectSettings/ProjectVersion.txt).`);
  const pid = await runningEditor(projectDir);
  if (pid) {
    // Already open: bring that editor forward; it picks up the new files when it's focused.
    await run('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { timeoutMs: 5000 });
    return { version, already: true };
  }
  const app = unityAppPath(version);
  if (!existsSync(app)) throw new Error(`Unity ${version} isn't installed (looked for ${app}). Install it from Unity Hub.`);
  const r = await run('open', ['-n', '-a', app, '--args', '-projectPath', projectDir], { timeoutMs: 15000 });
  if (r.code !== 0) throw new Error(`Couldn't open Unity: ${(r.stderr || r.stdout).trim()}`);
  return { version, already: false };
};
