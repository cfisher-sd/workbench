import { useEffect, useRef, useState } from 'react';
import { ItemIcon } from './ItemIcon.tsx';
import type { Environment } from '../../../shared/projectEnvs.ts';
import { ProjectEnvironmentsDialog } from './ProjectEnvironments.tsx';
import { EnvironmentPanels } from './EnvironmentInspector.tsx';
import type { Repo, Session } from '../../../shared/agents.ts';
import { ProjectQueuePanel } from './WorkQueue.tsx';
import { defaultSetup, type Item, type ProjectSetup } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';

/**
 * A project's setup: whether its work items are Jira tickets or its own (kept in its about.md), whether
 * quick add files here, its environments (in its environments.md), edited in a dialog, and its work queue.
 */
export function ProjectSetupPanel({ item, items, sessions, repos, onError, openEnv }: { item: Item; items: readonly Item[]; sessions: readonly Session[]; repos: readonly Repo[]; onError: (m: string | null) => void; openEnv: (id: string) => void }) {
  const [envs, setEnvs] = useState<Environment[] | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (editing) return;
    void api.projectEnvironments(item.id).then(
      (p) => setEnvs(p.environments),
      () => setEnvs([]),
    );
  }, [item.id, item.updatedAt, editing]);
  const setup: ProjectSetup = item.setup ?? defaultSetup();
  const save = (next: ProjectSetup) => void reportTo(onError)(api.updateItem(item.id, { setup: next }));
  const pick = useRef<HTMLInputElement>(null);
  const setIcon = (file: File | undefined) => {
    if (file) void reportTo(onError)(api.setProjectIcon(item.id, file));
  };
  return (
    <>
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
        <div className="setup-row project-icon-row">
          <span className="muted small">Icon</span>
          <ItemIcon item={item} size={28} />
          <input ref={pick} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" hidden onChange={(e) => { setIcon(e.target.files?.[0]); e.target.value = ''; }} />
          <button type="button" className="btn small" onClick={() => pick.current?.click()}>
            {setup.icon ? 'Change…' : 'Choose an image…'}
          </button>
          {setup.icon && (
            <button type="button" className="btn small danger-quiet" onClick={() => void reportTo(onError)(api.removeProjectIcon(item.id))}>
              Remove
            </button>
          )}
        </div>
        {editing && <ProjectEnvironmentsDialog project={item} close={() => setEditing(false)} />}
      </section>
      {envs === null ? null : <EnvironmentPanels project={item} envs={envs} sessions={sessions} onOpen={openEnv} onEdit={() => setEditing(true)} />}
      <ProjectQueuePanel project={item} items={items} sessions={sessions} repos={repos} />
    </>
  );
}
