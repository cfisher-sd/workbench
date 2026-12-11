import { lazy, Suspense, useState } from 'react';
import type { Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ActivityChip } from '../views/AgentsView.tsx';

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
 * Plan in it; after, it's the chat's terminal, with Stop, Close and Resume.
 */
export function AgentPane({ item, chat }: { item: Item; chat: Session | null }) {
  const planning = item.kind === 'initiative';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const explore = () => act(() => api.exploreItem(item.id));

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
          <>
            <button type="button" className="btn small" disabled={busy} title="Interrupt what Claude is doing (Esc). It stays running." onClick={() => void act(() => api.interruptClaude(chat.id))}>
              Stop
            </button>
            <button type="button" className="btn small" disabled={busy} title="End Claude. The conversation is saved; Resume picks it up." onClick={() => void act(() => api.closeClaude(chat.id))}>
              Close
            </button>
          </>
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
