import { useState } from 'react';
import { chatLight, type ChatLight } from '../../../shared/chatLights.ts';
import { workSession, type Session } from '../../../shared/agents.ts';
import { workItemsOf, type Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { useTicket } from '../jiraContext.ts';
import { showItem } from '../route.ts';
import { reportTo } from '../useAction.ts';
import { ConfirmDialog } from './ItemDialogs.tsx';

const AGENT_LABEL: Record<ChatLight, string> = {
  'needs-you': 'Its agent needs you',
  idle: 'Its agent finished its turn: your move',
  working: 'Its agent is working',
  waiting: 'Its agent is at the prompt',
  off: 'Its agent isn’t running',
};

/**
 * A thread's or initiative's Work: its work items, one per Jira ticket, laid out like Exploration's
 * artifacts: the ticket's summary, then its key, status and assignee (and its PR). Pressing one opens it,
 * with its own agent; a dot shows what that agent is doing. × takes it off (the ticket stays in Jira).
 */
export function WorkList({ item, items, sessions, onError }: { item: Item; items: readonly Item[]; sessions: readonly Session[]; onError: (m: string | null) => void }) {
  const work = workItemsOf(items, item.id);
  const [removing, setRemoving] = useState<Item | null>(null);
  if (work.length === 0) return null;
  return (
    <>
      <ul className="artifact-list work-list">
        {work.map((w) => (
          <WorkRow key={w.id} w={w} session={workSession(sessions, w.id)} remove={() => setRemoving(w)} />
        ))}
      </ul>
      {removing && (
        <ConfirmDialog title={`Take ${keyOf(removing)} off “${item.title}”?`} yes="Take it off" close={() => setRemoving(null)} confirm={() => reportTo(onError)(api.deleteItem(removing.id))}>
          <p className="muted small">The ticket stays in Jira; its agent session, if it has one, stays on the Agents tab.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

/** A work item's ticket key. */
export function keyOf(w: Item): string {
  const l = w.links.find((x) => x.type === 'jira');
  return l?.type === 'jira' ? l.key : w.title;
}

function WorkRow({ w, session, remove }: { w: Item; session: Session | null; remove: () => void }) {
  const key = keyOf(w);
  const ticket = useTicket(key);
  const known = ticket && !ticket.missing ? ticket : null;
  const light = session ? chatLight(session) : null;
  const where = [key, known ? known.status : ticket?.missing ? 'not found in Jira' : '', known ? (known.assignee ?? 'unassigned') : '', session?.pr ? `PR #${session.pr.number}` : ''].filter(Boolean).join(' · ');
  return (
    <li className={w.status !== 'open' ? 'is-done' : undefined}>
      <span className="artifact-icon work-icon" aria-hidden="true">
        {light ? <span className={`chat-dot light-${light}`} title={AGENT_LABEL[light]} /> : '◆'}
      </span>
      <span className="artifact-text">
        <button type="button" className="work-open" onClick={() => showItem(w.id)} title="Open it, with its agent">
          {known?.summary ?? w.title}
        </button>
        <span className="artifact-where">{where}</span>
      </span>
      <button type="button" className="check-remove artifact-remove" aria-label={`Take ${key} off`} title="Take it off (the ticket stays in Jira)" onClick={remove}>
        ×
      </button>
    </li>
  );
}
