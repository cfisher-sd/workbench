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
import type { Db } from './db.ts';

/**
 * Holds each tab's signal (set by its source), what was acknowledged (kept as the `lights` doc), and calls
 * `onChange` with the lights whenever they change.
 */
export class LightsService {
  private readonly db: Db;
  private readonly prefs: () => LightPrefs;
  private readonly onChange: (lights: Lights) => void;
  private signals: Signals = emptySignals();
  private acked: Acked;
  private last = '';

  private constructor(db: Db, acked: Acked, prefs: () => LightPrefs, onChange: (lights: Lights) => void) {
    this.db = db;
    this.acked = acked;
    this.prefs = prefs;
    this.onChange = onChange;
  }

  static async load(db: Db, prefs: () => LightPrefs, onChange: (lights: Lights) => void): Promise<LightsService> {
    const raw = db.getDoc('lights') as { acked?: unknown } | undefined;
    return new LightsService(db, normalizeAcked(raw?.acked), prefs, onChange);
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
    this.db.setDoc('lights', { acked: this.acked });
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
