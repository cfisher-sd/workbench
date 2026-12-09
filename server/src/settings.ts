import { normalizeSettings, type Settings } from '../../shared/settings.ts';
import type { Db } from './db.ts';

/** Settings, as the `settings` doc. */
export class SettingsStore {
  private readonly db: Db;
  private current: Settings;

  private constructor(db: Db, current: Settings) {
    this.db = db;
    this.current = current;
  }

  static async load(db: Db): Promise<SettingsStore> {
    return new SettingsStore(db, normalizeSettings(db.getDoc('settings')));
  }

  get(): Settings {
    return this.current;
  }

  async save(raw: unknown): Promise<Settings> {
    const next = normalizeSettings(raw);
    this.db.setDoc('settings', next);
    this.current = next;
    return next;
  }
}
