// Tests set up checkouts as a project's environments, the way Workbench reads them now.

import type { Repo } from '../../shared/agents.ts';
import type { Environment } from '../../shared/projectEnvs.ts';

type Call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => Promise<{ statusCode: number; json: () => any }>;

/**
 * The environments a checkout set up as a Repo was: a Unity one, or a web app's when its agents stay on
 * its branch; and worktrees of it (with room for plenty) when it makes them.
 */
export function envsOf(r: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Environment[] {
  const out: Environment[] = [
    {
      id: r.id,
      type: r.kind ?? (r.agentBranch === 'current' ? 'web' : 'unity'),
      name: r.name ?? r.id,
      path: r.path,
      unityProject: r.unityProject ?? '',
      serverProject: r.serverProject ?? '',
      url: r.appUrl ?? '',
      test: r.test ?? '',
      base: r.base ?? 'main',
      prefix: r.branchPrefix ?? '',
      queue: r.queueInPlace ?? false,
    },
  ];
  if (r.hostsWorktrees !== false) {
    out.push({ id: `${r.id}-worktrees`, type: 'worktrees', name: `Worktrees of ${r.id}`, from: r.id, folder: r.worktreeRoot ?? '', limit: r.worktreeLimit || 20, sparse: r.sparse ? (r.defaultDirs ?? []) : [], presets: r.presets ?? [], land: r.land ?? false, setup: r.setup ?? '', queue: r.queueWorktrees ?? false });
  }
  return out;
}

/** Makes these the checkouts: the environments of a project called Code (made if it isn't there). Answers its id. */
export async function useRepos(call: Call, repos: (Partial<Repo> & Pick<Repo, 'id' | 'path'>)[], title = 'Code'): Promise<string> {
  const items = (await call('GET', '/api/items')).json() as { id: string; kind: string; title: string }[];
  const id = items.find((i) => i.kind === 'project' && i.title === title)?.id ?? (await call('POST', '/api/items', { kind: 'project', title })).json().id;
  // A checkout is one project's: another that has it lets it go.
  for (const p of items.filter((i) => i.kind === 'project' && i.id !== id)) {
    const had = (await call('GET', `/api/projects/${p.id}/environments`)).json().environments as Environment[];
    const kept = had.filter((e) => !repos.some((r) => r.id === e.id || (e.type === 'worktrees' ? r.id === e.from : r.path === e.path)));
    if (kept.length !== had.length) await call('PUT', `/api/projects/${p.id}/environments`, { environments: kept });
  }
  const r = await call('PUT', `/api/projects/${id}/environments`, { environments: repos.flatMap(envsOf) });
  if (r.statusCode !== 200) throw new Error(`Couldn’t set the environments: ${JSON.stringify(r.json())}`);
  return id;
}
