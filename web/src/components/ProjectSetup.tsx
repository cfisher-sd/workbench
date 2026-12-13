import { useEffect, useState } from 'react';
import type { Environment } from '../../../shared/projectEnvs.ts';
import { ProjectEnvironmentsDialog } from './ProjectEnvironments.tsx';
import { EnvironmentPanels } from './EnvironmentInspector.tsx';
import type { Session } from '../../../shared/agents.ts';
import { defaultSetup, type Item, type ProjectSetup } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';

/**
 * A project's setup: whether its work items are Jira tickets or its own (kept in its about.md), whether
 * quick add files here, and its environments (in its environments.md), edited in a dialog.
 */
export function ProjectSetupPanel({ item, sessions, onError, openEnv }: { item: Item; sessions: readonly Session[]; onError: (m: string | null) => void; openEnv: (id: string) => void }) {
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
        <div className="setup-row">
          <span className="muted small">Quick add</span>
          <label className="check wraps">
            <input type="checkbox" checked={setup.inbox} onChange={(e) => save({ ...setup, inbox: e.target.checked })} /> ⌘I files here (with where you were), not on the Workshop list
          </label>
        </div>
        {editing && <ProjectEnvironmentsDialog project={item} close={() => setEditing(false)} />}
      </section>
      {envs === null ? null : <EnvironmentPanels project={item} envs={envs} sessions={sessions} onOpen={openEnv} onEdit={() => setEditing(true)} />}
    </>
  );
}
