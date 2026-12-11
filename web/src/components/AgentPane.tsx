import { lazy, Suspense, useState } from 'react';
import type { Repo, Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { useAction } from '../useAction.ts';
import { go } from '../route.ts';
import { ActivityChip } from '../views/AgentsView.tsx';
import { keyOf } from './WorkList.tsx';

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
export function AgentPane({ item, chat }: { item: Item; chat: Session | null }) {
  const planning = item.kind === 'initiative';
  const { busy, error, run: act } = useAction();
  const explore = () => act(() => api.openItemChat(item.id));

  if (!chat) {
    return (
      <div className="pane agent-pane unexplored">
        <button type="button" className="explore-slot" disabled={busy || item.status !== 'open'} onClick={() => void explore()}>
          {planning ? <PlanIcon /> : <ExploreIcon />}
          <span className="explore-label">{busy ? 'Starting Claude…' : planning ? 'Plan' : 'Explore'}</span>
          <span className="muted small explore-hint">
            {item.status !== 'open'
              ? `Reopen the ${item.kind} to ${planning ? 'plan' : 'explore'} it.`
              : planning
                ? 'A chat with Claude in this initiative’s folder, for shaping the work: where it stands, what’s missing, and splitting it into threads and sub-initiatives, which it can make for you.'
                : 'A chat with Claude in this thread’s folder: it reads what’s there, saves what’s worth keeping beside it, keeps the description current, and can start new threads.'}
          </span>
        </button>
        {error && <p className="error small agent-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="pane agent-pane">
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
 * dashed box asks which repo; after, the session's terminal, with Close and Resume.
 */
export function WorkAgentPane({ item, session, repos }: { item: Item; session: Session | null; repos: readonly Repo[] }) {
  const hosts = repos.filter((r) => r.hostsWorktrees);
  const [repoId, setRepoId] = useState(() => localStorage.getItem('workbench.workRepo') ?? '');
  const repo = hosts.find((r) => r.id === repoId) ?? hosts[0];
  // Where it works: '' a new worktree; else a checkout of yours (one with a Unity project), directly.
  const places = repos.filter((r) => r.unityProject);
  const [where, setWhere] = useState(() => localStorage.getItem('workbench.workWhere') ?? '');
  const place = places.find((r) => r.id === where) ?? null;
  const { busy, error, run: act } = useAction();
  // The session started but the ticket didn't move: said under the terminal, not blocking anything.
  const [ticketError, setTicketError] = useState<string | null>(null);
  const start = () => {
    if (!repo) return;
    localStorage.setItem('workbench.workRepo', repo.id);
    localStorage.setItem('workbench.workWhere', place?.id ?? '');
    void act(async () => {
      const s = await api.startSession({ repoId: repo.id, itemId: item.id, inPlace: place?.id ?? null, dirs: !place && repo.sparse ? repo.defaultDirs : undefined });
      // Work has started: a To Do ticket moves to In Progress (Workbench does it, not the agent).
      const key = keyOf(item);
      if (/^[A-Z][A-Z0-9]+-\d+$/.test(key)) await api.startTicket(key).catch((err: unknown) => setTicketError(err instanceof Error ? err.message : String(err)));
      return s;
    });
  };

  if (!session) {
    return (
      <div className="pane agent-pane unexplored">
        <div className="explore-slot work-slot">
          <WorkIcon />
          <span className="explore-label">{busy ? 'Starting Claude…' : 'Start agent'}</span>
          {hosts.length === 0 ? (
            <span className="muted small explore-hint">None of your repos makes worktrees. Turn it on for one in Settings → Agents.</span>
          ) : (
            <>
              <span className="muted small explore-hint">
                {place
                  ? `A Claude Code session on a branch of its own, directly in ${place.name}: it can check its work in the Unity Editor you have open there. ${place.name}’s changes are stashed first.`
                  : 'A Claude Code session on a branch of its own, in a new worktree, starting from the ticket and what its thread knows.'}
              </span>
              <span className="work-start">
                {!place && (
                  <select aria-label="Repo" value={repo?.id ?? ''} onChange={(e) => setRepoId(e.target.value)} disabled={busy}>
                    {hosts.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                )}
                {places.length > 0 && (
                  <select aria-label="Where it works" value={place?.id ?? ''} onChange={(e) => setWhere(e.target.value)} disabled={busy}>
                    <option value="">in a new worktree</option>
                    {places.map((r) => (
                      <option key={r.id} value={r.id}>
                        directly in {r.name}
                      </option>
                    ))}
                  </select>
                )}
                <button type="button" className="btn primary" disabled={busy || item.status !== 'open'} onClick={start}>
                  Start
                </button>
              </span>
              <button type="button" className="link-btn" onClick={() => go({ kind: 'tab', tab: 'agents', focus: `new:item:${item.id}` })}>
                More choices (branch, folders) on the Agents tab
              </button>
            </>
          )}
        </div>
        {error && <p className="error small agent-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="pane agent-pane">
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

/** A wrench: work. */
function WorkIcon({ size = 40 }: { size?: number }) {
  return (
    <svg className="explore-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L3.6 17.1a1.8 1.8 0 0 0 2.5 2.5l5.7-5.7a4 4 0 0 0 5.1-5.4l-2.5 2.5-2.4-.6-.6-2.4Z" fill="currentColor" fillOpacity="0.12" />
    </svg>
  );
}
