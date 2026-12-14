import { useEffect, useState } from 'react';
import type { Session } from '../../../shared/agents.ts';
import { projectOf, type Item } from '../../../shared/items.ts';
import { planQueue, queueConfigs, type QueueEntry, type QueueState } from '../../../shared/queue.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api, QUEUE_EVENT } from '../api.ts';
import { showItem } from '../route.ts';
import { useEnvironments } from '../views/EnvironmentsView.tsx';
import { keyOf } from './WorkList.tsx';

/**
 * The work queues, at the top of the Agents tab: each project's work items you've marked ready, each with
 * where it starts or why it waits (the same answer the server acts on, shared/queue.ts), under whether
 * that project's queue is on. A project's queue is switched in its environments (environments.md).
 * Hidden while nothing is ready and every queue is off.
 */
export function WorkQueuePanel({ items, sessions, settings }: { items: readonly Item[]; sessions: readonly Session[]; settings: Settings }) {
  const repos = settings.agents.repos;
  const { envs } = useEnvironments();
  const [state, setState] = useState<QueueState>({ projects: {} });
  useEffect(() => {
    const load = () => void api.queue().then(setState, () => undefined);
    load();
    window.addEventListener(QUEUE_EVENT, load);
    return () => window.removeEventListener(QUEUE_EVENT, load);
  }, []);
  const changes = Object.fromEntries((envs ?? []).map((e) => [e.id, e.changes]));
  const plan = planQueue(items, sessions, repos, changes, queueConfigs(state));
  // Grouped by project: those with something ready, and those whose queue is on.
  const groups = new Map<string, QueueEntry[]>();
  for (const id of Object.keys(state.projects)) if (state.projects[id]!.on) groups.set(id, []);
  for (const e of plan) {
    const id = projectOf(items, e.item)?.id ?? '';
    groups.set(id, [...(groups.get(id) ?? []), e]);
  }
  if (groups.size === 0) return null;
  return (
    <section className="card work-queue" aria-label="Work queue">
      <header className="work-queue-head">
        <h2>Work queue</h2>
        <span className="muted small">{plan.length === 0 ? 'Nothing ready.' : `${plan.length} ready`}</span>
      </header>
      {[...groups].map(([projectId, entries]) => {
        const project = items.find((i) => i.id === projectId);
        const q = state.projects[projectId];
        return (
          <div key={projectId || 'none'} className="work-queue-project">
            <h3>
              {project ? (
                <button type="button" className="link-btn inline" onClick={() => showItem(project.id)} title="Open the project (its queue is switched in its environments)">
                  {project.title}
                </button>
              ) : (
                'No project'
              )}{' '}
              <span className={`small ${q?.on ? 'good' : 'muted'}`}>{q?.on ? 'Queue on' : 'Queue off'}</span>
            </h3>
            {entries.length === 0 ? (
              <p className="muted small">Nothing ready. Mark a work item ready to go (in its inspector) once its brief is set, and it waits here for an environment.</p>
            ) : (
              <ul className="work-queue-list">
                {entries.map((e) => {
                  const repo = e.start ? repos.find((r) => r.id === e.start!.repoId) : null;
                  const failed = q?.errors[e.item.id];
                  return (
                    <li key={e.item.id}>
                      <button type="button" className="link-btn inline" onClick={() => showItem(e.item.id)}>
                        {keyOf(e.item) !== e.item.title ? `${keyOf(e.item)} · ` : ''}
                        {e.item.title}
                      </button>
                      <p className="small">
                        {failed ? (
                          <span className="error">Couldn’t start: {failed.message}</span>
                        ) : e.start && repo ? (
                          <span className="good">Starting {e.start.inPlace ? `directly in ${repo.name}` : `in a new worktree from ${repo.factoryName || repo.name}`}…</span>
                        ) : (
                          <span className="muted">Waiting: {e.waiting}</span>
                        )}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}
