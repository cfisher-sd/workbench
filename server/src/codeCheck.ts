import { realpathSync } from 'node:fs';
import { loadError } from '../../shared/serverStatus.ts';
import type { Runner } from './exec.ts';

/**
 * Whether the server code on disk loads, so a restart won't leave Workbench down: its entry parses, and
 * the app and everything it imports load (without starting anything). Null if so, else why not. Type
 * errors don't stop it from running, so they aren't checked here.
 */
export async function checkCode(dir: string, run: Runner): Promise<string | null> {
  // Node names files by their real path (/private/var, not /var), so strip that.
  const root = realpathSync(dir);
  const entry = await run(process.execPath, ['--check', 'server/src/index.ts'], { cwd: root, timeoutMs: 20_000 });
  if (entry.code !== 0) return loadError(entry.stderr || entry.stdout, root);
  const app = await run(process.execPath, ['--input-type=module', '-e', "await import('./server/src/app.ts')"], { cwd: root, timeoutMs: 30_000 });
  if (app.code !== 0) return loadError(app.stderr || app.stdout, root);
  return null;
}
