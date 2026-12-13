import { normalizeSettings, type Settings } from '../../shared/settings.ts';
import type { Db } from './db.ts';
import type { Repo } from '../../shared/agents.ts';

/**
 * Settings, as the `settings` doc. Its checkouts (`agents.repos`) aren't kept here: they come from the
 * projects' environments, through `useRepos`.
 */
export class SettingsStore {
  private readonly db: Db;
  private current: Settings;
  private repos: (() => Repo[]) | null = null;
  private shown: { repos: Repo[]; base: Settings; settings: Settings } | null = null;

  private constructor(db: Db, current: Settings) {
    this.db = db;
    this.current = current;
  }

  static async load(db: Db): Promise<SettingsStore> {
    return new SettingsStore(db, normalizeSettings(db.getDoc('settings')));
  }

  /** The checkouts saved here before environments, for the one-time move into projects. */
  legacyRepos(): Repo[] {
    return this.current.agents.repos;
  }

  /** From now on, the checkouts are these (and none are saved). */
  useRepos(repos: () => Repo[]): void {
    this.repos = repos;
  }

  get(): Settings {
    if (!this.repos) return this.current;
    const repos = this.repos();
    // The same object while nothing changed, so callers comparing it see no change.
    if (this.shown?.repos !== repos || this.shown.base !== this.current) {
      this.shown = { repos, base: this.current, settings: { ...this.current, agents: { ...this.current.agents, repos } } };
    }
    return this.shown.settings;
  }

  async save(raw: unknown): Promise<Settings> {
    const next = normalizeSettings(raw);
    if (this.repos) next.agents.repos = [];
    this.db.setDoc('settings', next);
    this.current = next;
    this.shown = null;
    return this.get();
  }
}
