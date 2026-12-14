// Each project's environments, from `environments.md` in its folder (see shared/projectEnvs.ts), and
// Workbench's checkouts built from them. The files are read again whenever one changes (by mtime), so an
// edit made outside Workbench counts as soon as it's saved.

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Repo } from '../../shared/agents.ts';
import type { Item } from '../../shared/items.ts';
import type { QueueConfig } from '../../shared/queue.ts';
import {
  cleanEnvironments,
  ENVIRONMENTS_FILE,
  envProblem,
  hardEnvs,
  parseEnvironmentsFile,
  queuePlaces,
  reposFrom,
  writeEnvironmentsFile,
  type Environment,
  type ProjectEnvironments,
} from '../../shared/projectEnvs.ts';

export class EnvStoreError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Deps {
  root: string;
  projects: () => readonly Item[];
  /** The agents an environment has (by repo id): their titles; none means it can go. */
  agentsIn: (envId: string) => string[];
}

export class EnvStore {
  private readonly deps: Deps;
  private key = '';
  private cache: ProjectEnvironments[] = [];
  private repoCache: Repo[] = [];

  constructor(deps: Deps) {
    this.deps = deps;
  }

  private file(p: Item): string {
    return path.join(this.deps.root, p.path ?? '', ENVIRONMENTS_FILE);
  }

  private projects(): Item[] {
    return this.deps.projects().filter((i) => i.kind === 'project' && i.status !== 'dropped');
  }

  /** Every project's environments, as their files say now. */
  list(): ProjectEnvironments[] {
    const projects = this.projects();
    const stamps = projects.map((p) => {
      try {
        return `${p.id}:${p.path}:${statSync(this.file(p)).mtimeMs}`;
      } catch {
        return `${p.id}:-`;
      }
    });
    const key = stamps.join('|') + projects.map((p) => p.title).join('|');
    if (key === this.key) return this.cache;
    this.cache = projects.map((p) => {
      let text = '';
      try {
        text = readFileSync(this.file(p), 'utf8');
      } catch {
        text = '';
      }
      const parsed = parseEnvironmentsFile(text);
      return { projectId: p.id, projectTitle: p.title, ...parsed };
    });
    // A file edited by hand can claim another's checkout: the project first in order keeps it.
    const kept: ProjectEnvironments[] = [];
    for (const p of this.cache) {
      const envs = p.environments.filter((e) => e.type === 'worktrees' || envProblem([e], kept) === null);
      kept.push({ ...p, environments: envs.filter((e) => e.type !== 'worktrees' || hardEnvs(envs).some((h) => h.id === e.from)) });
    }
    this.cache = kept;
    this.repoCache = reposFrom(kept);
    this.key = key;
    return this.cache;
  }

  /** Whether the files changed since last read. */
  changed(): boolean {
    const before = this.key;
    this.list();
    return this.key !== before;
  }

  repos(): Repo[] {
    this.list();
    return this.repoCache;
  }

  of(projectId: string): ProjectEnvironments {
    const p = this.projects().find((x) => x.id === projectId);
    if (!p) throw new EnvStoreError(404, 'No such project.');
    return this.list().find((x) => x.projectId === projectId) ?? { projectId, projectTitle: p.title, environments: [], queue: false, notes: '' };
  }

  /** Each project's work queue, by project id: on or off, and the environments it may use, in order. */
  queues(): Record<string, QueueConfig> {
    return Object.fromEntries(this.list().map((p) => [p.projectId, { on: p.queue, places: queuePlaces(p) }]));
  }

  /** Switches the project's work queue on or off, in its environments.md. */
  setQueue(projectId: string, on: boolean): ProjectEnvironments {
    const current = this.of(projectId);
    const p = this.projects().find((x) => x.id === projectId)!;
    if (current.queue !== on) this.write(p, current.environments, current.notes, on);
    return this.of(projectId);
  }

  /**
   * The project's list, replaced (and its queue switched, when `queue` is given): refused if it claims
   * another project's checkout, or drops or moves one an agent has.
   */
  save(projectId: string, raw: unknown, queue?: boolean): ProjectEnvironments {
    const current = this.of(projectId);
    const p = this.projects().find((x) => x.id === projectId)!;
    const next = cleanEnvironments(raw);
    if (Array.isArray(raw) && next.length < raw.length) throw new EnvStoreError(400, 'An environment needs a folder (a full path), or for worktrees, the checkout they come from.');
    const problem = envProblem(
      next,
      this.list().filter((x) => x.projectId !== projectId),
    );
    if (problem) throw new EnvStoreError(409, problem);
    for (const old of hardEnvs(current.environments)) {
      const now = hardEnvs(next).find((e) => e.id === old.id);
      if (now && now.path === old.path) continue;
      const agents = this.deps.agentsIn(old.id);
      if (agents.length > 0) throw new EnvStoreError(409, `${old.name} has agents (${agents.slice(0, 3).join(', ')}). Remove them before ${now ? 'moving it' : 'taking it away'}.`);
    }
    this.write(p, next, current.notes, queue ?? current.queue);
    return this.of(projectId);
  }

  /** Writes a project's file, with its notes kept. */
  write(p: Item, envs: readonly Environment[], notes: string, queue = false): void {
    const file = this.file(p);
    if (envs.length === 0 && !notes && !queue && !existsSync(file)) return;
    writeFileSync(file, writeEnvironmentsFile(envs, notes, queue));
    this.key = '';
  }
}
