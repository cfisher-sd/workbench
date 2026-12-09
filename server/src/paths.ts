import os from 'node:os';
import path from 'node:path';

export const APP_ID = 'com.cfisher-sd.workbench';
export const DEFAULT_PORT = 4646;

/** Where settings and state live. Tests point this at a temp folder. */
export function dataDir(): string {
  return process.env.WORKBENCH_DATA_DIR ?? path.join(os.homedir(), 'Library', 'Application Support', 'Workbench');
}

export function port(): number {
  const p = Number(process.env.WORKBENCH_PORT);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
}

/** The checkout Workbench runs from. */
export function appDir(): string {
  return path.resolve(import.meta.dirname, '..', '..');
}

/** The built web bundle. */
export function webDistDir(): string {
  return path.join(appDir(), 'web', 'dist');
}
