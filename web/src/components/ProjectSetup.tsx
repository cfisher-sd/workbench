import { useEffect, useState } from 'react';
import { envKind, type Repo } from '../../../shared/agents.ts';
import { defaultSetup, type Item, type ProjectSetup } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';

const KIND_NAME = { unity: 'Unity checkout', app: 'web app', plain: 'checkout' } as const;

/**
 * A project's setup: whether its work items are Jira tickets or its own, and the checkouts its agents
 * work in (the first is where its code lives: its chats run there). Kept in its about.md.
 */
export function ProjectSetupPanel({ item, onError }: { item: Item; onError: (m: string | null) => void }) {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  useEffect(() => {
    void api.settings().then((s) => setRepos(s.agents.repos), () => setRepos([]));
  }, []);
  const setup: ProjectSetup = item.setup ?? defaultSetup();
  const save = (next: ProjectSetup) => void reportTo(onError)(api.updateItem(item.id, { setup: next }));
  const toggle = (id: string, on: boolean) => save({ ...setup, environments: on ? [...setup.environments, id] : setup.environments.filter((e) => e !== id) });
  const first = (id: string) => save({ ...setup, environments: [id, ...setup.environments.filter((e) => e !== id)] });
  const missing = setup.environments.filter((id) => repos && !repos.some((r) => r.id === id));
  return (
    <section className="inspect-section project-setup">
      <h3>Setup</h3>
      <div className="setup-row">
        <span className="muted small">Work items</span>
        <label className="check">
          <input type="radio" name={`tickets-${item.id}`} checked={setup.tickets === 'jira'} onChange={() => save({ ...setup, tickets: 'jira' })} /> Jira tickets
        </label>
        <label className="check">
          <input type="radio" name={`tickets-${item.id}`} checked={setup.tickets === 'none'} onChange={() => save({ ...setup, tickets: 'none' })} /> Its own, no Jira
        </label>
      </div>
      <div className="setup-row">
        <span className="muted small">Quick add</span>
        <label className="check">
          <input type="checkbox" checked={setup.inbox} onChange={(e) => save({ ...setup, inbox: e.target.checked })} /> ⌘I files here (with where you were), not on the Workshop list
        </label>
      </div>
      <div className="setup-row setup-envs">
        <span className="muted small">Where agents work</span>
        {repos === null ? (
          <span className="muted small">Looking…</span>
        ) : repos.length === 0 ? (
          <span className="muted small">No checkouts yet (Settings → Agents).</span>
        ) : (
          <ul>
            {repos.map((r) => {
              const on = setup.environments.includes(r.id);
              const main = setup.environments[0] === r.id;
              return (
                <li key={r.id}>
                  <label className="check">
                    <input type="checkbox" checked={on} onChange={(e) => toggle(r.id, e.target.checked)} /> {r.name}
                  </label>{' '}
                  <span className="muted small">
                    {KIND_NAME[envKind(r)]}
                    {r.agentBranch === 'current' ? ', stays on its branch' : ''}
                    {r.hostsWorktrees ? ', makes worktrees' : ''}
                  </span>
                  {on && (main ? <span className="pill small">its code</span> : <button type="button" className="link-btn inline" title="Where its chats run" onClick={() => first(r.id)}>make it where its code is</button>)}
                </li>
              );
            })}
          </ul>
        )}
        {setup.environments.length === 0 && repos && repos.length > 0 && <p className="muted small">None picked: its agents can work in every checkout with a Unity project, and its chats run in each thread’s folder.</p>}
        {missing.length > 0 && <p className="muted small">Not in Settings → Agents any more: {missing.join(', ')}.</p>}
      </div>
    </section>
  );
}
