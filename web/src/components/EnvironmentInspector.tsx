import { useEffect, useState, type ReactNode } from 'react';
import type { Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import { factories, hardEnvs, type Environment, type Factory, type HardEnv } from '../../../shared/projectEnvs.ts';
import { api } from '../api.ts';
import { showItem } from '../route.ts';
import { EnvCard, useEnvironments } from '../views/EnvironmentsView.tsx';
import { ActivityChip } from '../views/AgentsView.tsx';
import { ProjectEnvironmentsDialog, TYPE_NAME } from './ProjectEnvironments.tsx';

/**
 * One of a project's environments, in the inspector in place of the project's own (back goes to it): how
 * it's set up, what's there now (its card, as on the Environments tab), and the agents working in it, or
 * for a worktree factory, the worktrees it has made.
 */
export function EnvironmentInspector({ project, envId, sessions, back }: { project: Item; envId: string; sessions: readonly Session[]; back: () => void }) {
  const [list, setList] = useState<Environment[] | null>(null);
  const [editing, setEditing] = useState(false);
  const { envs, error, act } = useEnvironments();
  useEffect(() => {
    if (editing) return;
    void api.projectEnvironments(project.id).then(
      (p) => setList(p.environments),
      () => setList([]),
    );
  }, [project.id, project.updatedAt, editing]);
  const env = list?.find((e) => e.id === envId) ?? null;
  const factoryOf = (h: HardEnv) => (list ? factories(list).find((f) => f.from === h.id) ?? null : null);
  return (
    <div className="inspect env-inspect" data-context={`Environment ${env?.name ?? envId} of ${project.title}`}>
      <div className="env-inspect-top">
        <button type="button" className="link-btn inspect-back" onClick={back}>
          ‹ {project.title}
        </button>
      </div>
      {list === null ? (
        <p className="muted small inspect-pad">Reading it…</p>
      ) : !env ? (
        <p className="muted inspect-pad">{project.title} has no environment called {envId} any more.</p>
      ) : (
        <>
          <section className="inspect-section">
            <div className="env-inspect-head">
              <span className={`env-type type-${env.type}`}>{TYPE_NAME[env.type]}</span>
              <h2>{env.name}</h2>
              <button type="button" className="btn small" onClick={() => setEditing(true)}>
                Edit
              </button>
            </div>
            {env.type === 'worktrees' ? <FactoryFacts f={env} list={list} /> : <HardFacts e={env} factory={factoryOf(env)} />}
          </section>
          {error && <p className="error small inspect-pad">{error}</p>}
          {env.type === 'worktrees' ? (
            <FactoryNow f={env} list={list} sessions={sessions} />
          ) : (
            <>
              <HoldersNow e={env} sessions={sessions} />
              <section className="inspect-section">
                <h3>Now</h3>
                {envs === null ? <p className="muted small">Looking…</p> : (() => {
                  const info = envs.find((x) => x.id === env.id);
                  return info ? <EnvCard env={info} all={envs} act={act} compact /> : <p className="muted small">Its folder isn’t there.</p>;
                })()}
              </section>
            </>
          )}
        </>
      )}
      {editing && <ProjectEnvironmentsDialog project={project} openId={envId} close={() => setEditing(false)} />}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function HardFacts({ e, factory }: { e: HardEnv; factory: Factory | null }) {
  return (
    <dl className="env-facts">
      <Fact label="Folder">
        <code>{e.path}</code>
      </Fact>
      {e.type === 'unity' ? (
        <>
          <Fact label="Unity project">{e.unityProject || <span className="muted">none set</span>}</Fact>
          <Fact label="Server">{e.serverProject ? <code>{e.serverProject}</code> : <span className="muted">none set</span>}</Fact>
        </>
      ) : (
        <Fact label="Address">{e.url ? <a href={e.url} target="_blank" rel="noreferrer">{e.url}</a> : <span className="muted">none set</span>}</Fact>
      )}
      <Fact label="Tests">{e.test ? <code>{e.test}</code> : e.type === 'unity' && e.serverProject ? <span className="muted">dotnet test of the server</span> : <span className="muted">none</span>}</Fact>
      <Fact label="Agents">{e.type === 'unity' ? 'One at a time, each on a branch of its own' : 'One at a time, on the branch it’s on'}</Fact>
      <Fact label="Branches">
        from origin/{e.base}
        {e.prefix ? <>, named {e.prefix}…</> : null}
      </Fact>
      <Fact label="Worktrees">{factory ? `${factory.name}, up to ${factory.limit}` : <span className="muted">none made from it</span>}</Fact>
    </dl>
  );
}

function FactoryFacts({ f, list }: { f: Factory; list: Environment[] }) {
  const from = hardEnvs(list).find((h) => h.id === f.from);
  return (
    <dl className="env-facts">
      <Fact label="Of">{from ? from.name : f.from}</Fact>
      <Fact label="At most">{f.limit} at once</Fact>
      <Fact label="Made in">
        <code>{f.folder || `${from?.path ?? f.from}-worktrees`}</code>
      </Fact>
      <Fact label="Folders">{f.sparse.length > 0 ? f.sparse.join(', ') : 'the whole repo'}</Fact>
      {f.presets.length > 0 && <Fact label="Presets">{f.presets.map((p) => p.name).join(', ')}</Fact>}
    </dl>
  );
}

const who = (s: Session) => s.ticket ?? s.title;

function AgentLink({ s }: { s: Session }) {
  return s.itemId ? (
    <button type="button" className="link-btn inline" onClick={() => showItem(s.itemId!)}>
      {who(s)}
    </button>
  ) : (
    <span>{who(s)}</span>
  );
}

/** Who works in a checkout now. */
function HoldersNow({ e, sessions }: { e: HardEnv; sessions: readonly Session[] }) {
  const here = sessions.filter((s) => s.kind === 'agent' && s.inPlace && s.repoId === e.id && s.status !== 'failed');
  return (
    <section className="inspect-section">
      <h3>Agent</h3>
      {here.length === 0 ? (
        <p className="muted small">No agent works here now.</p>
      ) : (
        <ul className="plain-list">
          {here.map((s) => (
            <li key={s.id}>
              <AgentLink s={s} /> <span className="muted small">{s.terminal ? 'Claude open' : 'Claude closed'} · on {s.branch}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The worktrees a factory has made, a tile each: its agent, branch, PR, and its server and tests (its card, opened in place). */
function FactoryNow({ f, list, sessions }: { f: Factory; list: Environment[]; sessions: readonly Session[] }) {
  void list;
  const made = sessions.filter((s) => s.kind === 'agent' && s.repoId === f.from && !s.inPlace && !s.parked && s.status !== 'failed');
  const { envs, act } = useEnvironments();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="inspect-section">
      <h3>
        Worktrees · {made.length} of {f.limit}
      </h3>
      {made.length === 0 ? (
        <p className="muted small">None now. Each agent started in a worktree gets one here.</p>
      ) : (
        <div className="wt-tiles">
          {made.map((s) => {
            const info = envs?.find((e) => e.id === `wt-${s.id}`) ?? null;
            const t = info?.tests?.run ?? null;
            const live = info?.runs.some((r) => r.live) ?? false;
            const isOpen = open === s.id;
            return (
              <article key={s.id} className={`wt-tile${isOpen ? ' is-open' : ''}`} data-context={`Worktree of ${who(s)}`}>
                <header className="wt-tile-head">
                  {s.itemId ? (
                    <button type="button" className="link-btn wt-tile-title" title="Open its work item" onClick={() => showItem(s.itemId!)}>
                      {who(s)}
                    </button>
                  ) : (
                    <strong className="wt-tile-title">{who(s)}</strong>
                  )}
                  <ActivityChip s={s} />
                </header>
                {s.ticket && s.title !== s.ticket && <p className="wt-tile-sub muted small">{s.title}</p>}
                <ul className="wt-tile-facts">
                  <li>
                    <code>{s.branch}</code>
                    {info?.changes ? <span className="muted"> · {info.changes} changed</span> : null}
                  </li>
                  <li>
                    {s.pr ? (
                      <a href={s.pr.url} target="_blank" rel="noreferrer">
                        PR #{s.pr.number} {s.pr.draft && s.pr.state === 'OPEN' ? 'draft' : s.pr.state.toLowerCase()}
                      </a>
                    ) : (
                      <span className="muted">No PR yet</span>
                    )}
                  </li>
                  {info?.solution && (
                    <li>
                      <span className={`env-dot${info.server ? ' on' : live ? ' starting' : ''}`} aria-hidden="true" /> {info.server ? 'Server running' : live ? 'Server starting' : 'Server not running'}
                    </li>
                  )}
                  {info?.tests && (
                    <li>
                      <span className={`env-dot${t?.live ? ' starting' : t && t.exitCode === 0 ? ' on' : t ? ' bad' : ''}`} aria-hidden="true" /> {t?.live ? 'Tests running' : t ? (t.exitCode === 0 ? 'Tests passed' : 'Tests failed') : 'Tests not run'}
                    </li>
                  )}
                </ul>
                {info && (
                  <button type="button" className="link-btn small wt-tile-more" onClick={() => setOpen(isOpen ? null : s.id)}>
                    {isOpen ? '▾ Hide its server and tests' : '▸ Its server and tests'}
                  </button>
                )}
                {isOpen && info && envs && <EnvCard env={info} all={envs} act={act} compact />}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * The project's environments as panels, one each, in its inspector: what each is and how it stands now
 * (its branch, the agent there, its server, Unity or app, its last tests; a factory's worktrees against
 * its limit). Pressing one opens it in the inspector.
 */
export function EnvironmentPanels({ project, envs, sessions, onOpen, onEdit }: { project: Item; envs: Environment[]; sessions: readonly Session[]; onOpen: (id: string) => void; onEdit: () => void }) {
  const { envs: live } = useEnvironments();
  return (
    <section className="inspect-section env-panels-section">
      <div className="env-panels-head">
        <h3>Environments</h3>
        <button type="button" className="link-btn inline small" onClick={onEdit}>
          {envs.length > 0 ? 'Edit' : 'Add one'}
        </button>
      </div>
      {envs.length === 0 ? (
        <p className="muted small">None yet, so {project.title}’s threads chat but no agent can start.</p>
      ) : (
        <div className="env-panels">
          {envs.map((e) => {
            const info = live?.find((x) => x.id === e.id) ?? null;
            const lines: ReactNode[] = [];
            if (e.type === 'worktrees') {
              const made = sessions.filter((s) => s.kind === 'agent' && s.repoId === e.from && !s.inPlace && !s.parked && s.status !== 'failed');
              const from = hardEnvs(envs).find((h) => h.id === e.from);
              if (!e.name.includes(from?.name ?? e.from)) lines.push(`Of ${from?.name ?? e.from}`);
              lines.push(
                <>
                  <strong className={made.length >= e.limit ? 'warn-text' : ''}>
                    {made.length} of {e.limit}
                  </strong>{' '}
                  in use
                </>,
              );
              if (made.length > 0) lines.push(<span className="muted">{made.map(who).join(', ')}</span>);
            } else {
              const holder = sessions.find((s) => s.kind === 'agent' && s.inPlace && s.repoId === e.id && s.status !== 'failed');
              lines.push(
                info?.branch ? (
                  <>
                    On <code>{info.branch}</code>
                    {info.changes ? <span className="muted"> · {info.changes} changed</span> : null}
                  </>
                ) : (
                  <span className="muted">{live ? 'Its folder isn’t there' : 'Looking…'}</span>
                ),
              );
              lines.push(holder ? <strong>{who(holder)}’s agent works here</strong> : <span className="muted">No agent here</span>);
              if (info?.unity) lines.push(<Dot on={info.unity.open} text={info.unity.open ? 'Unity open' : 'Unity not open'} />);
              if (info?.solution) lines.push(<Dot on={info.server !== null} text={info.server ? 'Server running' : info.runs.some((r) => r.live) ? 'Server starting' : 'Server not running'} />);
              if (info?.app) lines.push(<Dot on={info.app.up} text={info.app.up ? 'App up' : 'App not answering'} />);
              const t = info?.tests?.run;
              if (t) lines.push(<Dot on={!t.live && t.exitCode === 0} bad={!t.live && t.exitCode !== 0} text={t.live ? 'Tests running' : t.exitCode === 0 ? 'Tests passed' : 'Tests failed'} />);
            }
            return (
              <button key={e.id} type="button" className={`env-panel type-${e.type}`} onClick={() => onOpen(e.id)} title={`Open ${e.name}`}>
                <span className="env-panel-head">
                  <strong>{e.name}</strong>
                  <span className="env-panel-kind">{TYPE_NAME[e.type]}</span>
                </span>
                <span className="env-panel-body">
                  {lines.map((l, i) => (
                    <span key={i} className="env-panel-line">
                      {l}
                    </span>
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Dot({ on, bad = false, text }: { on: boolean; bad?: boolean; text: string }) {
  return (
    <>
      <span className={`env-dot${on ? ' on' : bad ? ' bad' : ''}`} aria-hidden="true" /> {text}
    </>
  );
}
