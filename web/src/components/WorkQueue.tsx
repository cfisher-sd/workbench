import { useEffect, useState } from 'react';
import type { Session } from '../../../shared/agents.ts';
import { projectOf, type Item } from '../../../shared/items.ts';
import { planQueue, type QueueState } from '../../../shared/queue.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api, QUEUE_EVENT } from '../api.ts';
import { showItem } from '../route.ts';
import { useAction } from '../useAction.ts';
import { useEnvironments } from '../views/EnvironmentsView.tsx';
import { keyOf } from './WorkList.tsx';

/**
 * The work queue, at the top of the Agents tab: work items you've marked ready, each with where it starts
 * or why it waits (the same answer the server acts on, shared/queue.ts), and the switch that lets
 * Workbench start them by itself. Hidden while nothing is ready and the queue is off.
 */
export function WorkQueuePanel({ items, sessions, settings }: { items: readonly Item[]; sessions: readonly Session[]; settings: Settings }) {
  const on = settings.agents.queue;
  const repos = settings.agents.repos;
  const { envs } = useEnvironments();
  const { busy, error, run } = useAction();
  const [state, setState] = useState<QueueState>({ errors: {} });
  useEffect(() => {
    const load = () => void api.queue().then(setState, () => undefined);
    load();
    window.addEventListener(QUEUE_EVENT, load);
    return () => window.removeEventListener(QUEUE_EVENT, load);
  }, []);
  const changes = Object.fromEntries((envs ?? []).map((e) => [e.id, e.changes]));
  const plan = planQueue(items, sessions, repos, changes);
  if (plan.length === 0 && !on) return null;
  const toggle = () => run(() => api.saveSettings({ ...settings, agents: { ...settings.agents, queue: !on } }).then(() => (on ? undefined : api.runQueue())));
  return (
    <section className="card work-queue" aria-label="Work queue">
      <header className="work-queue-head">
        <h2>Work queue</h2>
        <span className="muted small">{plan.length === 0 ? 'Nothing ready.' : `${plan.length} ready`}</span>
        <span className="agent-bar-gap" />
        <label className="switch small" title={on ? 'Workbench starts ready work items by itself as their environments come free' : 'Ready work items wait for you to start them'}>
          <input type="checkbox" checked={on} disabled={busy} onChange={() => void toggle()} /> Start them by itself
        </label>
      </header>
      {error && <p className="error small">{error}</p>}
      {plan.length === 0 ? (
        <p className="muted small">Mark a work item ready to go (in its inspector) once its brief is set, and it waits here for an environment.</p>
      ) : (
        <ul className="work-queue-list">
          {plan.map((e) => {
            const project = projectOf(items, e.item);
            const repo = e.start ? repos.find((r) => r.id === e.start!.repoId) : null;
            const failed = state.errors[e.item.id];
            return (
              <li key={e.item.id}>
                <button type="button" className="link-btn inline" onClick={() => showItem(e.item.id)}>
                  {keyOf(e.item) !== e.item.title ? `${keyOf(e.item)} · ` : ''}
                  {e.item.title}
                </button>
                <span className="muted small"> {project ? `in ${project.title}` : ''}</span>
                <p className="small">
                  {failed ? (
                    <span className="error">Couldn’t start: {failed.message}</span>
                  ) : e.start && repo ? (
                    <span className="good">{on ? 'Starting' : 'Can start'} {e.start.inPlace ? `directly in ${repo.name}` : `in a new worktree from ${repo.factoryName || repo.name}`}{on ? '…' : ' once the queue is on.'}</span>
                  ) : (
                    <span className="muted">Waiting: {e.waiting}</span>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
