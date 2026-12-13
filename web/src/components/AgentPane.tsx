import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { ConfirmDialog, Dialog } from './ItemDialogs.tsx';
import { LingeringPanel } from './Lingering.tsx';
import { sparseSummary } from '../../../shared/environments.ts';
import type { Repo, Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { useAction } from '../useAction.ts';
import { go, showItem } from '../route.ts';
import { ActivityChip } from '../views/AgentsView.tsx';
import { keyOf } from './WorkList.tsx';
import { useEnvironments } from '../views/EnvironmentsView.tsx';
import { ProjectEnvironmentsDialog } from './ProjectEnvironments.tsx';

const TerminalPane = lazy(() => import('./TerminalPane.tsx').then((m) => ({ default: m.TerminalPane })));

/** A folded map: planning. */
function PlanIcon({ size = 40 }: { size?: number }) {
  return (
    <svg className="explore-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20Z" fill="currentColor" fillOpacity="0.12" />
      <path d="M9 4v13.5M15 6.5V20" />
    </svg>
  );
}

/** A compass: exploring. */
function ExploreIcon({ size = 40 }: { size?: number }) {
  return (
    <svg className="explore-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M15.8 8.2 13.4 13.4 8.2 15.8 10.6 10.6Z" fill="currentColor" fillOpacity="0.25" />
      <circle cx="12" cy="12" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * The third panel, for a thread or initiative: its one chat with Claude, in its folder (a thread's to
 * explore it, an initiative's to plan it). Until then the space is held by a dashed box with Explore or
 * Plan in it; after, it's the chat's terminal, with Close and Resume (Esc in the terminal interrupts Claude).
 */
export function AgentPane({ item, chat, code = null }: { item: Item; chat: Session | null; code?: string | null }) {
  const planning = item.kind === 'initiative';
  // A project's own chat, about it as a whole.
  const whole = item.kind === 'project';
  const { busy, error, run: act } = useAction();
  const explore = () => act(() => api.openItemChat(item.id));

  if (!chat) {
    return (
      <div className="pane agent-pane unexplored">
        <button type="button" className="explore-slot" disabled={busy || item.status !== 'open'} onClick={() => void explore()}>
          {planning || whole ? <PlanIcon /> : <ExploreIcon />}
          <span className="explore-label">{busy ? 'Starting Claude…' : whole ? 'Talk it over' : planning ? 'Plan' : 'Explore'}</span>
          <span className="muted small explore-hint">
            {item.status !== 'open'
              ? `Reopen the ${item.kind} to ${whole ? 'talk it over' : planning ? 'plan' : 'explore'} it.`
              : whole
                ? `A chat with Claude ${code ? `in your ${code} checkout, with the project’s folder beside it,` : 'in the project’s folder,'} about the project as a whole: where it stands, what’s in it and what’s next. It can add initiatives and threads for you.`
                : planning
                ? `A chat with Claude ${code ? `in your ${code} checkout, with this initiative’s folder beside it,` : 'in this initiative’s folder,'} for shaping the work: where it stands, what’s missing, and splitting it into threads and sub-initiatives, which it can make for you.`
                : `A chat with Claude ${code ? `in your ${code} checkout, where the code is, with this thread’s folder beside it` : 'in this thread’s folder'}: it reads what’s there, saves what’s worth keeping in the thread’s folder, keeps the description current, and can start new threads.`}
          </span>
        </button>
        {error && <p className="error small agent-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="pane agent-pane" data-context={`Chat: ${chat.title}`}>
      <div className="agent-bar">
        <ActivityChip s={chat} />
        {chat.activity === 'needs-you' && chat.activityNote && <span className="small muted agent-note">{chat.activityNote}</span>}
        <span className="agent-bar-gap" />
        {chat.terminal ? (
          <button type="button" className="btn small" disabled={busy} title="End Claude. The conversation is saved; Resume picks it up." onClick={() => void act(() => api.closeClaude(chat.id))}>
            Close
          </button>
        ) : (
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void explore()}>
            Resume
          </button>
        )}
        <button type="button" className="btn small icon-btn" title="Open it on the Assistant tab" aria-label="Open this chat on the Assistant tab" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: chat.id })}>
          ⤢
        </button>
      </div>
      {error && <p className="error small agent-error">{error}</p>}
      <div className="agent-body">
        {chat.terminal ? (
          <Suspense fallback={<div className="terminal-idle muted">Loading the terminal…</div>}>
            <TerminalPane key={chat.id} sessionId={chat.id} onEnded={() => {}} />
          </Suspense>
        ) : (
          <div className="terminal-idle">
            <p className="muted">{chat.activityNote ?? 'Claude isn’t running.'}</p>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void explore()}>
              Resume
            </button>
          </div>
        )}
      </div>
      <div className="pane-foot" aria-hidden="true">
        Agent
      </div>
    </div>
  );
}

/**
 * The third panel for a work item: its own agent, a Claude Code session on a branch of its own in a
 * worktree of the repo you pick (so a thread's tickets can each have one running at once). Until then a
 * card per place it could work (see StartChoices); after, the session's terminal, with Close and Resume.
 */
export function WorkAgentPane({ item, session, sessions, repos, project }: { item: Item; session: Session | null; sessions: readonly Session[]; repos: readonly Repo[]; project: Item | null }) {
  const { busy, error, run: act } = useAction();
  // The session started but the ticket didn't move: said under the terminal, not blocking anything.
  const [ticketError, setTicketError] = useState<string | null>(null);
  // The choice last started with: its card is marked, as where you usually start.
  const last = localStorage.getItem('workbench.workChoice') ?? '';
  const start = (repo: Repo, inPlace: boolean) => {
    localStorage.setItem('workbench.workChoice', `${inPlace ? 'in' : 'tree'}:${repo.id}`);
    void act(async () => {
      const s = await api.startSession({ repoId: repo.id, itemId: item.id, inPlace: inPlace ? repo.id : null, dirs: !inPlace && repo.sparse ? repo.defaultDirs : undefined });
      // Work has started: a To Do ticket moves to In Progress (Workbench does it, not the agent).
      const key = keyOf(item);
      if (/^[A-Z][A-Z0-9]+-\d+$/.test(key)) await api.startTicket(key).catch((err: unknown) => setTicketError(err instanceof Error ? err.message : String(err)));
      return s;
    });
  };

  if (!session) return <StartChoices item={item} repos={repos} project={project} sessions={sessions} busy={busy} error={error} last={last} start={start} />;

  return (
    <div className="pane agent-pane" data-context={`Agent: ${session.title}`}>
      <div className="agent-bar">
        <ActivityChip s={session} />
        {session.activity === 'needs-you' && session.activityNote && <span className="small muted agent-note">{session.activityNote}</span>}
        <span className="agent-bar-gap" />
        {session.terminal ? (
          <button type="button" className="btn small" disabled={busy} title="End Claude. The conversation is saved; Resume picks it up." onClick={() => void act(() => api.closeClaude(session.id))}>
            Close
          </button>
        ) : (
          session.status === 'ready' && <button type="button" className="btn small primary" disabled={busy} onClick={() => void act(() => api.startClaude(session.id))}>
            Resume
          </button>
        )}
        <button type="button" className="btn small icon-btn" title="Open it on the Agents tab: its changes, push and PR" aria-label="Open this session on the Agents tab" onClick={() => go({ kind: 'tab', tab: 'agents', focus: session.id })}>
          ⤢
        </button>
      </div>
      {error && <p className="error small agent-error">{error}</p>}
      {ticketError && <p className="error small agent-error">Its ticket didn’t move to In Progress: {ticketError}</p>}
      <div className="agent-body">
        {session.terminal ? (
          <Suspense fallback={<div className="terminal-idle muted">Loading the terminal…</div>}>
            <TerminalPane key={session.id} sessionId={session.id} onEnded={() => {}} />
          </Suspense>
        ) : (
          <div className="terminal-idle">
            {session.status === 'creating' ? (
              <p className="muted">{session.note ?? 'Making its worktree…'}</p>
            ) : session.status === 'failed' ? (
              <p className="error small">{session.note ?? 'Its worktree couldn’t be made.'}</p>
            ) : (
              <>
                <p className="muted">{session.activityNote ?? 'Claude isn’t running.'}</p>
                {session.parked && <p className="muted small">It’s parked, with no folder: Resume makes a worktree on its branch first. Or Move it to a checkout from the ticket.</p>}
                <button type="button" className="btn primary" disabled={busy} onClick={() => void act(() => api.startClaude(session.id))}>
                  Resume
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="pane-foot" aria-hidden="true">
        Agent
      </div>
    </div>
  );
}

/**
 * Where a work item's agent starts, as a card per choice from its project's environments: directly in
 * each checkout (one agent at a time), or in a new worktree from each worktree factory (beside other
 * agents, up to its limit). Each says what the folder holds (sparse or full, from git), what's there now,
 * and what starting does to it. A project with none can't start one: it says so, with a way to add one.
 */
function StartChoices({ item, repos, project, sessions, busy, error, last, start }: { item: Item; repos: readonly Repo[]; project: Item | null; sessions: readonly Session[]; busy: boolean; error: string | null; last: string; start: (repo: Repo, inPlace: boolean) => void }) {
  const { envs } = useEnvironments();
  const [editing, setEditing] = useState(false);
  const direct = project ? repos.filter((r) => r.projectId === project.id) : [];
  const trees = direct.filter((r) => r.hostsWorktrees);
  const inWorktrees = (r: Repo) => sessions.filter((x) => x.kind === 'agent' && x.repoId === r.id && !x.inPlace && !x.parked && x.status !== 'failed').length;
  // An agent already working in a checkout has it: one at a time.
  const holder = (r: Repo) => sessions.find((x) => x.kind === 'agent' && x.inPlace && x.repoId === r.id && x.status !== 'failed') ?? null;
  // A checkout taken by another ticket's agent: asked now whether that one's done (its PR from GitHub,
  // its ticket from Jira), which frees it if so. Once per holder while this is open.
  const [checks, setChecks] = useState<Record<string, string>>({});
  const holders = direct.map(holder).filter((x): x is Session => x !== null);
  const holderIds = holders.map((h) => h.id).join(',');
  useEffect(() => {
    for (const h of holders) {
      if (checks[h.id]) continue;
      setChecks((c) => ({ ...c, [h.id]: 'checking' }));
      api.checkDone(h.id).then(
        (r) => setChecks((c) => ({ ...c, [h.id]: r.done ? `done: ${r.done}` : 'not done' })),
        (err: unknown) => setChecks((c) => ({ ...c, [h.id]: `failed: ${err instanceof Error ? err.message : String(err)}` })),
      );
    }
  }, [holderIds]);
  // Why the holder is done, if it is: what the check found, or what it already knows (a merged or closed PR).
  const doneOf = (h: Session): string | null => {
    const c = checks[h.id] ?? '';
    if (c.startsWith('done: ')) return c.slice(6);
    return h.pr && h.pr.state !== 'OPEN' ? `PR #${h.pr.number} is ${h.pr.state.toLowerCase()}` : null;
  };
  const [parking, setParking] = useState<{ repo: Repo; holder: Session } | null>(null);
  const [parked, setParked] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<Repo | null>(null);
  // Starting in a checkout with lingering changes: asked first, with the list.
  const [starting, setStarting] = useState<Repo | null>(null);
  const closed = item.status !== 'open';
  const card = (key: string, cls: string, title: string, lead: string, facts: ReactNode[], action: ReactNode) => (
    <article key={key} className={`start-card ${cls}${last === key ? ' is-last' : ''}`} data-context={`Start agent card: ${title}`}>
      <header>
        <h3>{title}</h3>
        {last === key && <span className="start-last">last used</span>}
      </header>
      <p className="start-lead">{lead}</p>
      <ul className="start-facts">
        {facts.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
      </ul>
      <div className="start-action">{action}</div>
    </article>
  );
  return (
    <div className="pane agent-pane">
      <div className="start-choices">
        <div className="start-intro">
          <WorkIcon size={30} />
          <div>
            <h2>{busy ? 'Starting Claude…' : 'Start agent'}</h2>
            <p className="muted small">
              A Claude Code session{direct.every((r) => r.agentBranch === 'current') && trees.length === 0 ? '' : ' on a branch of its own'}, starting from the {item.links.some((l) => l.type === 'jira') ? 'ticket' : 'work item'} and what its thread knows.{direct.length > 0 ? ' Pick where it works.' : ''}
            </p>
          </div>
        </div>
        {(parked ?? error) && <p className="error small">{parked ?? error}</p>}
        {direct.length > 0 && (
          <section className="start-group">
            <h4>{direct.some((r) => r.kind === 'unity') ? 'Directly in a checkout · with your Unity Editor' : 'Directly in a checkout · one agent at a time'}</h4>
            <div className="start-grid">
              {direct.map((r) => {
                const env = envs?.find((e) => e.id === r.id);
                const taken = holder(r);
                // One that left with its Claude still open there: it would edit beside the next.
                const stray = taken ? null : (sessions.find((x) => x.kind === 'agent' && x.parked && x.terminal && x.repoId === r.id) ?? null);
                return card(
                  `in:${r.id}`,
                  'is-direct',
                  `Directly in ${r.name}`,
                  r.kind === 'unity'
                    ? `It works in your ${r.name} checkout itself, so it can check prefabs and scenes in the Unity Editor there.`
                    : `It works in your ${r.name} checkout itself${r.agentBranch === 'current' ? ', on the branch it’s on' : ''}, one agent at a time.`,
                  [
                    // A server from before it said can't tell sparse from full: don't guess.
                    env && env.sparse !== undefined ? sparseSummary(env.sparse) : envs && !env ? 'Your checkout as it is.' : 'Looking at it…',
                    r.kind === 'web' ? (
                      r.appUrl ? (
                        <>
                          Serves <code>{r.appUrl}</code>
                          {env?.app && <strong className={env.app.up ? 'good' : ''}>{env.app.up ? ', up now' : ', not answering'}</strong>}
                        </>
                      ) : (
                        'No address set for its app.'
                      )
                    ) : !r.unityProject ? (
                      'No Unity project set.'
                    ) : env?.unity ? (
                      <>
                        Unity project {env.unity.project}: <strong className={env.unity.open ? 'good' : ''}>{env.unity.open ? 'open now' : 'not open'}</strong>
                      </>
                    ) : (
                      `Unity project ${r.unityProject}`
                    ),
                    env?.branch && r.agentBranch === 'current' ? (
                      <>
                        Now on <code>{env.branch}</code>, where it works as it is: no branch of its own, nothing stashed
                        {env.changes ? `, ${env.changes} uncommitted change${env.changes === 1 ? '' : 's'} there now.` : '.'}
                      </>
                    ) : env?.branch ? (
                      <>
                        Now on <code>{env.branch}</code>
                        {env.changes ? (
                          <>
                            {' '}with {env.changes} lingering change{env.changes === 1 ? '' : 's'}, stashed when it starts.{' '}
                            <button type="button" className="link-btn inline holder-link" onClick={() => setReviewing(r)}>
                              Review them
                            </button>
                          </>
                        ) : (
                          ', nothing changed'
                        )}
                      </>
                    ) : (
                      'Its own changes are stashed first'
                    ),
                    taken ? (
                      <>
                        <strong className="warn-text">
                          {taken.itemId ? (
                            <button type="button" className="link-btn inline holder-link" title={`Open ${taken.ticket ?? taken.title}`} onClick={() => showItem(taken.itemId!)}>
                              {taken.ticket ?? taken.title}
                            </button>
                          ) : (
                            (taken.ticket ?? taken.title)
                          )}
                          ’s agent works here now.
                        </strong>{' '}
                        {(() => {
                          const c = checks[taken.id] ?? 'checking';
                          const who = taken.ticket ?? 'It';
                          const done = doneOf(taken);
                          if (done) return `${who} is done because ${done}. ${taken.terminal ? `Its Claude is still open, so ${r.name} stays in use until you close it.` : `${r.name} will be free in a moment.`}`;
                          if (c === 'checking') return `Checking whether ${who} is done…`;
                          if (c.startsWith('failed: ')) return `Couldn’t check whether ${who} is done (${c.slice(8)}).`;
                          return `${who} isn’t done${taken.pr ? ` (PR #${taken.pr.number} open)` : ' (no PR yet)'}.`;
                        })()}
                      </>
                    ) : stray ? (
                      <strong className="warn-text">
                        {stray.itemId ? (
                          <button type="button" className="link-btn inline holder-link" title={`Open ${stray.ticket ?? stray.title}`} onClick={() => showItem(stray.itemId!)}>
                            {stray.ticket ?? stray.title}
                          </button>
                        ) : (
                          (stray.ticket ?? stray.title)
                        )}
                        ’s Claude still runs here, though its agent left. Close it before another starts.
                      </strong>
                    ) : (
                      'One agent at a time; don’t switch its branch while it works.'
                    ),
                  ],
                  taken ? (
                    <button type="button" className="btn" disabled={busy || closed || taken.status !== 'ready'} onClick={() => setParking({ repo: r, holder: taken })}>
                      {doneOf(taken) ? (taken.terminal ? `Close ${taken.ticket ?? 'its'} Claude and start here` : 'Start here') : `Park ${taken.ticket ?? 'its'} agent and start here`}
                    </button>
                  ) : stray ? (
                    <button type="button" className="btn" disabled={busy || closed} title="Ends it. The conversation is saved; Resume carries on in a worktree." onClick={() => void api.closeClaude(stray.id).catch((e: Error) => setParked(e.message))}>
                      Close {stray.ticket ?? 'its'} Claude
                    </button>
                  ) : (
                    <button type="button" className={`btn${last === `in:${r.id}` ? ' primary' : ''}`} disabled={busy || closed} onClick={() => (env?.changes && r.agentBranch !== 'current' ? setStarting(r) : start(r, true))}>
                      Start in {r.name}
                    </button>
                  ),
                );
              })}
            </div>
          </section>
        )}
        {trees.length > 0 && (
          <section className="start-group">
            <h4>In a new worktree · beside other agents</h4>
            <div className="start-grid">
              {trees.map((r) => {
                const held = inWorktrees(r);
                const full = r.worktreeLimit > 0 && held >= r.worktreeLimit;
                return card(
                  `tree:${r.id}`,
                  'is-tree',
                  r.factoryName || `New worktree from ${r.name}`,
                  `A folder of its own on a new branch from origin/${r.base}, so several agents can work at once without touching your checkouts.`,
                  [
                    r.sparse ? sparseSummary(r.defaultDirs) : 'Full checkout, the whole repo.',
                    r.kind === 'unity' ? 'Never opened in Unity, so its agent doesn’t use the Unity tools. Move it to a checkout to check its work there.' : 'Its app isn’t served from here. Its branch comes back by merging, when it’s done.',
                    full ? (
                      <strong className="warn-text">
                        {held} of {r.worktreeLimit} worktrees in use, its limit. Remove one that’s done first.
                      </strong>
                    ) : (
                      `${held} of ${r.worktreeLimit} worktrees in use, made under ${r.worktreeRoot || `${r.name}-worktrees`}. Your ${r.name} checkout isn’t touched.`
                    ),
                  ],
                  <button type="button" className={`btn${last === `tree:${r.id}` ? ' primary' : ''}`} disabled={busy || closed || full} onClick={() => start(r, false)}>
                    Start in a worktree
                  </button>,
                );
              })}
            </div>
          </section>
        )}
        {direct.length === 0 && (
          <div className="start-none">
            <p className="muted">{project ? `${project.title} has no environments yet, so there’s nowhere for an agent to work. Its threads can still chat.` : 'This isn’t in a project, so there’s nowhere for an agent to work.'}</p>
            {project && (
              <button type="button" className="btn" onClick={() => setEditing(true)}>
                Add an environment
              </button>
            )}
          </div>
        )}
        {editing && project && <ProjectEnvironmentsDialog project={project} close={() => setEditing(false)} />}
        {direct.length > 0 && (
          <button type="button" className="link-btn start-more" onClick={() => go({ kind: 'tab', tab: 'agents', focus: `new:item:${item.id}` })}>
            More choices (branch, folders) on the Agents tab
          </button>
        )}
      </div>
      {starting && (
        <Dialog title={`Start in ${starting.name}?`} close={() => setStarting(null)}>
          <p className="small">{starting.name} has changes left from before. Throw away what you don’t want first, or just start: what’s left is stashed, not lost.</p>
          <div className="linger-dialog">
            <LingeringPanel envId={starting.id} envName={starting.name} changes={envs?.find((e) => e.id === starting.id)?.changes ?? null} always />
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setStarting(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const r = starting;
                setStarting(null);
                start(r, true);
              }}
            >
              Start in {starting.name}
            </button>
          </div>
        </Dialog>
      )}
      {reviewing && (
        <Dialog title={`Lingering changes in ${reviewing.name}`} close={() => setReviewing(null)}>
          <div className="linger-dialog">
            <LingeringPanel envId={reviewing.id} envName={reviewing.name} changes={envs?.find((e) => e.id === reviewing.id)?.changes ?? null} always />
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setReviewing(null)}>
              Done
            </button>
          </div>
        </Dialog>
      )}
      {parking && (
        <ConfirmDialog
          title={doneOf(parking.holder) ? `${parking.holder.ticket ?? parking.holder.title} is done. Start here?` : `Park ${parking.holder.ticket ?? parking.holder.title}’s agent and start here?`}
          yes={doneOf(parking.holder) ? 'Start here' : 'Park it and start'}
          close={() => setParking(null)}
          confirm={async () => {
            setParked(null);
            try {
              await api.park(parking.holder.id, true);
            } catch (err) {
              setParked(err instanceof Error ? err.message : String(err));
              return;
            }
            start(parking.repo, true);
          }}
        >
          <p>
            {parking.holder.ticket ?? parking.holder.title}’s agent stops working in {parking.repo.name}, and this one starts there on a branch of its own.
          </p>
          <ul className="small">
            {doneOf(parking.holder) && <li>It’s done because {doneOf(parking.holder)}.</li>}
            {parking.holder.terminal && <li>Its Claude is closed. The conversation is saved.</li>}
            <li>It keeps its branch, commits{parking.holder.pr ? ` and PR #${parking.holder.pr.number}` : ''}. Resume it later and it gets a worktree of its own; or move it back to a checkout.</li>
            <li>Code or data it left uncommitted in {parking.repo.name} stops this, and you’re told which files. Unity’s leftovers don’t: what you don’t throw away below is stashed when this one starts.</li>
          </ul>
          <div className="linger-dialog">
            <LingeringPanel envId={parking.repo.id} envName={parking.repo.name} changes={envs?.find((e) => e.id === parking.repo.id)?.changes ?? null} always />
          </div>
        </ConfirmDialog>
      )}
      <div className="pane-foot" aria-hidden="true">
        Agent
      </div>
    </div>
  );
}

function WorkIcon({ size = 40 }: { size?: number }) {
  return (
    <svg className="explore-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L3.6 17.1a1.8 1.8 0 0 0 2.5 2.5l5.7-5.7a4 4 0 0 0 5.1-5.4l-2.5 2.5-2.4-.6-.6-2.4Z" fill="currentColor" fillOpacity="0.12" />
    </svg>
  );
}
