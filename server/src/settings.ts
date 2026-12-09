import path from 'node:path';
import { normalizeSettings, type Settings } from '../../shared/settings.ts';
import { readJson, writeJson } from './store.ts';

/** settings.json in the data folder. */
export class SettingsStore {
  private readonly file: string;
  private current: Settings;

  private constructor(file: string, current: Settings) {
    this.file = file;
    this.current = current;
  }

  static async load(dataDir: string): Promise<SettingsStore> {
    const file = path.join(dataDir, 'settings.json');
    return new SettingsStore(file, normalizeSettings(await readJson(file)));
  }

  get(): Settings {
    return this.current;
  }

  async save(raw: unknown): Promise<Settings> {
    this.current = normalizeSettings(raw);
    await writeJson(this.file, this.current);
    return this.current;
  }
}
