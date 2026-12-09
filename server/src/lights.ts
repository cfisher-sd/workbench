import path from 'node:path';
import {
  acknowledge,
  computeLights,
  emptySignals,
  normalizeAcked,
  type Acked,
  type LightPrefs,
  type Lights,
  type Signals,
  type TabSignal,
} from '../../shared/lights.ts';
import type { TabId } from '../../shared/types.ts';
import { readJson, writeJson } from './store.ts';

/**
 * Holds each tab's signal (set by its source), what was acknowledged (kept in lights.json), and calls
 * `onChange` with the lights whenever they change.
 */
export class LightsService {
  private readonly file: string;
  private readonly prefs: () => LightPrefs;
  private readonly onChange: (lights: Lights) => void;
  private signals: Signals = emptySignals();
  private acked: Acked;
  private last = '';

  private constructor(file: string, acked: Acked, prefs: () => LightPrefs, onChange: (lights: Lights) => void) {
    this.file = file;
    this.acked = acked;
    this.prefs = prefs;
    this.onChange = onChange;
  }

  static async load(dataDir: string, prefs: () => LightPrefs, onChange: (lights: Lights) => void): Promise<LightsService> {
    const file = path.join(dataDir, 'lights.json');
    const raw = (await readJson(file)) as { acked?: unknown } | undefined;
    return new LightsService(file, normalizeAcked(raw?.acked), prefs, onChange);
  }

  current(): Lights {
    return computeLights(this.signals, this.acked, this.prefs());
  }

  setSignal(tab: TabId, signal: TabSignal): void {
    this.signals = { ...this.signals, [tab]: signal };
    this.changed();
  }

  signal(tab: TabId): TabSignal {
    return this.signals[tab];
  }

  /** Opening a tab: its current green reasons count as seen. */
  async ack(tab: TabId): Promise<void> {
    this.acked = { ...this.acked, [tab]: acknowledge(this.acked[tab], this.signals[tab]) };
    await writeJson(this.file, { acked: this.acked });
    this.changed();
  }

  /** Settings changed, which may switch lights on or off. */
  changed(): void {
    const lights = this.current();
    const json = JSON.stringify(lights);
    if (json !== this.last) {
      this.last = json;
      this.onChange(lights);
    }
  }
}
