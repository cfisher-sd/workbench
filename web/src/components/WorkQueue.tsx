import { useCallback, useEffect, useState } from 'react';
import type { Repo, Session } from '../../../shared/agents.ts';
import { projectOf, type Item } from '../../../shared/items.ts';
import { factories, type Environment } from '../../../shared/projectEnvs.ts';
import { planQueue, queueConfigs, queuePlaceStatuses, queueStranded, readyItems, type ProjectQueueState, type QueueEntry, type QueueState } from '../../../shared/queue.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api, QUEUE_EVENT } from '../api.ts';
import { showItem, showQueue } from '../route.ts';
import { whenLabel } from '../time.ts';
import { useEnvironments } from '../views/EnvironmentsView.tsx';
import { keyOf } from './WorkList.tsx';

/** Each project's queue as the server's runner reports it, read again whenever it says one changed. */
export function useQueueState(): { state: QueueState; reload: () => void } {
  const [state, setState] = useState<QueueState>({ projects: {} });
  const reload = useCallback(() => void api.queue().then(setState, () => undefined), []);
  useEffect(() => {
    reload();
    window.addEventListener(QUEUE_EVENT, reload);
    return () => window.removeEventListener(QUEUE_EVENT, reload);
  }, [reload]);
  return { state, reload };
}

/** A project's queue, or off with nothing opted in when it has no environments.md. */
function queueOf(state: QueueState, projectId: string): ProjectQueueState {
  return state.projects[projectId] ?? { projectId, on: false, places: [], errors: {}, recent: [] };
}

/** The project's work items marked ready that have no agent yet. */
function readyIn(items: readonly Item[], sessions: readonly Session[], projectId: string): Item[] {
  return readyItems(items, sessions).filter((i) => projectOf(items, i)?.id === projectId);
}

/** The red pip a queue that's on but has no environment it can use shows wherever it shows. */
function StrandedPip() {
  return <span className="queue-pip bad" aria-hidden="true" />;
}

const STRANDED = 'On, but it has nothing to start work in';
const TICK_ONE = 'Tick “Used by the work queue” on a checkout or worktree factory in the project’s environments (Edit, beside Environments in its inspector).';

const label = (i: Item) => (keyOf(i) !== i.title ? `${keyOf(i)} · ${i.title}` : i.title);

/**
 * The work queues, at the top of the Agents tab: each project's work items you've marked ready, each with
 * where it starts or why it waits (the same answer the server acts on, shared/queue.ts), under whether
 * that project's queue is on. Each project links to its queue view, where its queue is switched.
 * Hidden while nothing is ready and every queue is off.
 */
export function WorkQueuePanel({ items, sessions, settings }: { items: readonly Item[]; sessions: readonly Session[]; settings: Settings }) {
  const repos = settings.agents.repos;
  const { envs } = useEnvironments();
  const { state } = useQueueState();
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
        const stranded = !!q && queueStranded(q, repos, projectId);
        return (
          <div key={projectId || 'none'} className="work-queue-project">
            <h3>
              {project ? (
                <button type="button" className="link-btn inline" onClick={() => showQueue(project.id)} title={`Open ${project.title}’s work queue`}>
                  {project.title}
                </button>
              ) : (
                'No project'
              )}{' '}
              {stranded && <StrandedPip />}
              <span className={`small ${stranded ? 'error' : q?.on ? 'good' : 'muted'}`}>{q?.on ? 'Queue on' : 'Queue off'}</span>
            </h3>
            {stranded && (
              <p className="small error">
                {STRANDED}: every ready item waits. {TICK_ONE}
              </p>
            )}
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

/**
 * The Work queue panel in a project's inspector, beside its environments: on or off, how many are ready,
 * how many agents work in the places it uses, and which those are. Pressing it opens the queue view.
 */
export function ProjectQueuePanel({ project, items, sessions, repos }: { project: Item; items: readonly Item[]; sessions: readonly Session[]; repos: readonly Repo[] }) {
  const { state } = useQueueState();
  const q = queueOf(state, project.id);
  const ready = readyIn(items, sessions, project.id).length;
  const places = queuePlaceStatuses(q, repos, sessions, {});
  const running = new Set(places.flatMap((p) => p.agents.map((a) => a.id))).size;
  const failed = Object.keys(q.errors).length;
  const stranded = queueStranded(q, repos, project.id);
  return (
    <section className="inspect-section">
      <button type="button" className="env-panel queue-panel" onClick={() => showQueue(project.id)} title={`Open ${project.title}’s work queue`}>
        <span className="env-panel-head">
          <strong>Work queue</strong>
          <span className={`queue-state${q.on ? ' on' : ''}${stranded ? ' bad' : ''}`}>
            {stranded && <StrandedPip />}
            {q.on ? 'On' : 'Off'}
          </span>
        </span>
        <span className="env-panel-body">
          <span className="env-panel-line">
            <strong>{ready}</strong> ready · <strong>{running}</strong> running
            {failed > 0 && <span className="error"> · {failed} failed to start</span>}
          </span>
          {stranded ? (
            <span className="env-panel-line error">No environment to use: nothing can start. Tick “Used by the work queue” on one.</span>
          ) : (
            <span className="env-panel-line muted">{places.length > 0 ? `Uses ${places.map((p) => p.name).join(', ')}` : 'No environment opted in'}</span>
          )}
        </span>
      </button>
    </section>
  );
}

/**
 * A project's work queue, in the inspector in place of the project's own (back goes to it): its switch,
 * the environments it uses and what holds each, its ready items with where each starts or why it waits
 * (planQueue, as the server decides), and what it started lately or failed to.
 */
export function QueueInspector({ project, items, sessions, repos, back, openEnv }: { project: Item; items: readonly Item[]; sessions: readonly Session[]; repos: readonly Repo[]; back: () => void; openEnv: (envId: string) => void }) {
  const { state, reload } = useQueueState();
  const { envs: live } = useEnvironments();
  const [list, setList] = useState<Environment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.projectEnvironments(project.id).then(
      (p) => setList(p.environments),
      () => setList([]),
    );
  }, [project.id, project.updatedAt]);
  const q = queueOf(state, project.id);
  const changes = Object.fromEntries((live ?? []).map((e) => [e.id, e.changes]));
  const places = queuePlaceStatuses(q, repos, sessions, changes);
  const plan = planQueue(items, sessions, repos, changes, queueConfigs(state)).filter((e) => projectOf(items, e.item)?.id === project.id);
  const failed = Object.entries(q.errors);
  const stranded = queueStranded(q, repos, project.id);
  const now = Date.now();
  const itemTitle = (id: string, fallback: string) => {
    const i = items.find((x) => x.id === id);
    return i ? label(i) : fallback;
  };
  const placeName = (repoId: string, inPlace: boolean) => {
    const r = repos.find((x) => x.id === repoId);
    if (!r) return repoId;
    return inPlace ? r.name : `a new worktree from ${r.factoryName || r.name}`;
  };
  // The environment a place is: the checkout, or the factory made from it.
  const envIdOf = (repoId: string, inPlace: boolean) => (inPlace ? repoId : (factories(list ?? []).find((f) => f.from === repoId)?.id ?? null));
  const flip = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.setQueue(project.id, !q.on);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="inspect env-inspect queue-inspect">
      <div className="env-inspect-top">
        <button type="button" className="link-btn inspect-back" onClick={back}>
          ‹ {project.title}
        </button>
      </div>
      <section className="inspect-section">
        <div className="env-inspect-head">
          <h2>Work queue</h2>
          <label className="check queue-switch" title="Start this project’s work items marked ready by themselves, in the environments it uses, as they come free">
            <input type="checkbox" checked={q.on} disabled={busy} onChange={() => void flip()} /> {stranded && <StrandedPip />}
            {q.on ? 'On' : 'Off'}
          </label>
        </div>
        <p className={stranded ? 'error small' : 'muted small'}>
          {stranded
            ? `${STRANDED}: none of the environments it uses can take work, so every ready item waits. ${TICK_ONE}`
            : q.on ? 'It starts each work item you mark ready, in your order, in the first environment below that’s free.' : 'Off: nothing starts by itself. Switch it on to start work items marked ready as the environments below come free.'}
        </p>
        {error && <p className="error small">{error}</p>}
      </section>

      <section className="inspect-section">
        <h3>Environments it uses</h3>
        {places.length === 0 ? (
          <p className="muted small">
            None yet. To let the queue use one, edit {project.title}’s environments (Edit, beside Environments in its inspector) and tick “Used by the work queue” on a checkout or a worktree factory.
          </p>
        ) : (
          <ul className="plain-list queue-places">
            {places.map((p) => {
              const envId = envIdOf(p.repoId, p.inPlace);
              return (
                <li key={`${p.repoId}-${p.inPlace}`}>
                  {envId ? (
                    <button type="button" className="link-btn inline" onClick={() => openEnv(envId)}>
                      {p.name}
                    </button>
                  ) : (
                    <span>{p.name}</span>
                  )}{' '}
                  <span className="muted small">{p.inPlace ? 'checkout' : `worktrees · ${p.agents.length}${p.limit > 0 ? ` of ${p.limit}` : ''}`}</span>
                  <p className="small">
                    {p.free ? <span className="good">Free</span> : <span className="muted">{p.held}</span>}
                    {p.agents.length > 0 && (
                      <>
                        {' '}
                        {p.agents.map((a, n) => (
                          <span key={a.id}>
                            {n > 0 ? ', ' : ''}
                            {a.itemId ? (
                              <button type="button" className="link-btn inline" onClick={() => showItem(a.itemId!)} title="Open its work item">
                                {a.ticket ?? a.title}
                              </button>
                            ) : (
                              (a.ticket ?? a.title)
                            )}
                          </span>
                        ))}
                      </>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="inspect-section">
        <h3>Ready · {plan.length}</h3>
        {plan.length === 0 ? (
          <p className="muted small">Nothing ready. Mark a work item ready to go (in its inspector) once its brief is set, and it waits here for an environment.</p>
        ) : (
          <ol className="work-queue-list queue-ready">
            {plan.map((e) => {
              const err = q.errors[e.item.id];
              return (
                <li key={e.item.id}>
                  <button type="button" className="link-btn inline" onClick={() => showItem(e.item.id)}>
                    {label(e.item)}
                  </button>
                  <p className="small">
                    {err ? (
                      <span className="error">Couldn’t start: {err.message}</span>
                    ) : e.start ? (
                      <span className="good">{q.on ? 'Starting' : 'Would start'} in {placeName(e.start.repoId, e.start.inPlace)}</span>
                    ) : (
                      <span className="muted">Waiting: {e.waiting}</span>
                    )}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {failed.length > 0 && (
        <section className="inspect-section">
          <h3>Failed to start</h3>
          <ul className="plain-list">
            {failed.map(([id, f]) => (
              <li key={id}>
                <button type="button" className="link-btn inline" onClick={() => showItem(id)}>
                  {itemTitle(id, id)}
                </button>{' '}
                <span className="muted small">{whenLabel(f.at, now)}</span>
                <p className="small error">{f.message}</p>
              </li>
            ))}
          </ul>
          <p className="muted small">It tries each again later, or as soon as the item changes.</p>
        </section>
      )}

      <section className="inspect-section">
        <h3>Started lately</h3>
        {q.recent.length === 0 ? (
          <p className="muted small">Nothing since Workbench started.</p>
        ) : (
          <ul className="plain-list">
            {q.recent.map((r) => (
              <li key={`${r.itemId}-${r.at}`}>
                <button type="button" className="link-btn inline" onClick={() => showItem(r.itemId)}>
                  {itemTitle(r.itemId, r.title)}
                </button>{' '}
                <span className="muted small">
                  in {placeName(r.repoId, r.inPlace)} · {whenLabel(r.at, now)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * The Work queue button at the right end of a project's crumb bar: its ready count when anything is
 * ready, a green pip while its queue is on (a big red one while it's on with no environment it can use). It opens the project's queue view (or, there, goes back).
 */
export function QueueButton({ project, items, sessions, repos, open }: { project: Item; items: readonly Item[]; sessions: readonly Session[]; repos: readonly Repo[]; open: boolean }) {
  const { state } = useQueueState();
  const q = queueOf(state, project.id);
  const on = q.on;
  const stranded = queueStranded(q, repos, project.id);
  const ready = readyIn(items, sessions, project.id).length;
  const title = `${project.title}’s work queue: ${stranded ? 'on, but it has no environment to start work in' : on ? 'on' : 'off'}, ${ready} ready`;
  return (
    <button type="button" className={`queue-btn${open ? ' active' : ''}`} aria-pressed={open} title={title} aria-label={title} onClick={() => (open ? showItem(project.id) : showQueue(project.id))}>
      {stranded ? <StrandedPip /> : on && <span className="queue-pip" aria-hidden="true" />}
      Work queue
      {ready > 0 && <span className="badge queue-count">{ready}</span>}
    </button>
  );
}
