import type { SystemSound } from '../../shared/calendar.ts';
import type { Runner } from './exec.ts';

export type SoundPlayer = (sound: SystemSound, volume: number) => Promise<void>;

/** Plays one of macOS's own alert sounds with afplay, so it sounds with no Workbench window open. */
export function afplayPlayer(runner: Runner): SoundPlayer {
  return async (sound, volume) => {
    const r = await runner('afplay', ['-v', volume.toFixed(2), `/System/Library/Sounds/${sound}.aiff`], { timeoutMs: 30_000 });
    if (r.code !== 0) {
      throw new Error(`afplay exited ${r.code}: ${r.stderr.trim().slice(0, 200)}`);
    }
  };
}
