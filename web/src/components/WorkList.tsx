import { TicketType } from './TicketType.tsx';
import { useContext, useState, type DragEvent } from 'react';
import { chatLight, type ChatLight } from '../../../shared/chatLights.ts';
import { workSession, type Session } from '../../../shared/agents.ts';
import { isDraft, workItemsOf, type Item } from '../../../shared/items.ts';
import { WORK_BUCKETS, workBucket, workMoveDelta, type WorkBucket } from '../../../shared/work.ts';
import { api } from '../api.ts';
import { JiraTickets } from '../jiraContext.ts';
import { showItem } from '../route.ts';
import { reportTo } from '../useAction.ts';
import { ConfirmDialog } from './ItemDialogs.tsx';

const AGENT_LABEL: Record<ChatLight, string> = {
  'needs-you': 'The agent needs you',
  idle: 'The agent finished its turn: your move',
  working: 'The agent is working',
  waiting: 'The agent is at the prompt',
  off: 'The agent isn’t running',
};

/**
 * A thread's or initiative's Work: its work items as cards, one per Jira ticket, in buckets by the
 * ticket's status (To do, Ready to go, In progress, Ready for QA, Done). Jira decides the bucket, except that one
 * still To do that's marked ready to go sits in Ready to go; drag a card within its bucket to
 * put them in your order. Each card shows the ticket's summary, then its type (a Bug's in red), key, status and assignee (and its
 * PR), with a dot for what its agent is doing; pressing one opens it, with its own agent. Go marks one not yet
 * started ready to go (and, pressed again on a ready one, takes it back) without opening it. × takes it off
 * (the ticket stays in Jira).
 */
export function WorkList({ item, items, sessions, onError }: { item: Item; items: readonly Item[]; sessions: readonly Session[]; onError: (m: string | null) => void }) {
  const tickets = useContext(JiraTickets);
  const work = workItemsOf(items, item.id);
  const [removing, setRemoving] = useState<Item | null>(null);
  // The card being dragged, and where it would go: before or after another card in its bucket.
  const [dragging, setDragging] = useState<{ id: string; bucket: WorkBucket } | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  if (work.length === 0) return null;
  const bucketOf = (w: Item) => workBucket(w, tickets[keyOf(w)]);

  const drop = (target: Item, after: boolean) => {
    if (!dragging) return;
    const delta = workMoveDelta(items, dragging.id, target.id, after);
    setDragging(null);
    setOver(null);
    if (delta !== 0) void reportTo(onError)(api.moveItem(dragging.id, delta));
  };

  return (
    <div className="work-buckets">
      {WORK_BUCKETS.map(({ bucket, title }) => {
        const cards = work.filter((w) => bucketOf(w) === bucket);
        if (cards.length === 0) return null;
        return (
          <section key={bucket} className={`work-bucket bucket-${bucket}`} aria-label={title}>
            <h4 className="work-bucket-head">
              {title} <span className="count">{cards.length}</span>
            </h4>
            <ul className="work-cards">
              {cards.map((w) => {
                const canDrop = dragging !== null && dragging.bucket === bucket && dragging.id !== w.id;
                return (
                  <WorkCard
                    key={w.id}
                    w={w}
                    items={items}
                    bucket={bucket}
                    session={workSession(sessions, w.id)}
                    onError={onError}
                    remove={() => setRemoving(w)}
                    dragging={dragging?.id === w.id}
                    line={canDrop && over?.id === w.id ? (over.after ? 'after' : 'before') : null}
                    onDragStart={() => setDragging({ id: w.id, bucket })}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    onDragOver={(e) => {
                      if (!canDrop) return;
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      const after = e.clientY > r.top + r.height / 2;
                      if (over?.id !== w.id || over.after !== after) setOver({ id: w.id, after });
                    }}
                    onDrop={(e) => {
                      if (!canDrop) return;
                      e.preventDefault();
                      drop(w, over?.after ?? false);
                    }}
                  />
                );
              })}
            </ul>
          </section>
        );
      })}
      {removing && (
        <ConfirmDialog title={`Take ${keyOf(removing)} off “${item.title}”?`} yes="Take it off" close={() => setRemoving(null)} confirm={() => reportTo(onError)(api.deleteItem(removing.id))}>
          <p className="muted small">{hasTicket(removing) ? 'The ticket stays in Jira; the agent session, if it has one, stays on the Agents tab.' : 'It’s deleted; the agent session, if it has one, stays on the Agents tab.'}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Whether a work item is a Jira ticket (else it's its project's own). */
function hasTicket(w: Item): boolean {
  return w.links.some((l) => l.type === 'jira');
}

const OWN_STAGE = { todo: 'To do', ready: 'Ready to go', doing: 'In progress', blocked: 'Blocked' } as const;

/** A work item's ticket key. */
export function keyOf(w: Item): string {
  const l = w.links.find((x) => x.type === 'jira');
  return l?.type === 'jira' ? l.key : w.title;
}

function WorkCard({
  w,
  items,
  bucket,
  session,
  onError,
  remove,
  dragging,
  line,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  w: Item;
  items: readonly Item[];
  bucket: WorkBucket;
  session: Session | null;
  onError: (m: string | null) => void;
  remove: () => void;
  dragging: boolean;
  line: 'before' | 'after' | null;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent<HTMLLIElement>) => void;
  onDrop: (e: DragEvent<HTMLLIElement>) => void;
}) {
  const key = keyOf(w);
  const ticket = useContext(JiraTickets)[key];
  const known = ticket && !ticket.missing ? ticket : null;
  const light = session ? chatLight(session) : null;
  const own = !hasTicket(w);
  const draft = own && isDraft(items, w);
  const ready = w.status === 'open' && w.stage === 'ready' && !session;
  // Go marks one not yet started ready to go (the work queue may start its agent); pressed again, it isn't.
  const canGo = w.status === 'open' && !draft && !session && (bucket === 'todo' || bucket === 'ready');
  const where = draft
    ? ['Draft: no ticket yet', session?.pr ? `PR #${session.pr.number}` : ''].filter(Boolean).join(' · ')
    : own
      ? [w.status === 'open' ? OWN_STAGE[w.stage] : 'Done', session?.pr ? `PR #${session.pr.number}` : ''].filter(Boolean).join(' · ')
      : [key, known ? known.status : ticket?.missing ? 'not found in Jira' : '', known ? (known.assignee ?? 'unassigned') : '', session?.pr ? `PR #${session.pr.number}` : ''].filter(Boolean).join(' · ');
  return (
    <li
      className={`work-card${w.status !== 'open' ? ' is-done' : ''}${draft ? ' is-draft' : ''}${ready ? ' is-ready' : ''}${dragging ? ' dragging' : ''}${line ? ` drop-${line}` : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <button type="button" className="work-open" onClick={() => showItem(w.id)} title="Open it, with the agent">
        <span className="work-title">{known?.summary ?? w.title}</span>
        <span className="artifact-where">
          {known && <TicketType type={known.issueType} />}
          {where}
        </span>
      </button>
      {canGo && (
        <button
          type="button"
          className={`work-go${ready ? ' is-on' : ''}`}
          aria-pressed={ready}
          title={ready ? 'Ready to go: the work queue may start its agent. Press to take it back to To do' : 'Go: its brief is set, so mark it ready to go and the work queue may start its agent'}
          onClick={() => void reportTo(onError)(api.updateItem(w.id, { stage: ready ? 'todo' : 'ready' }))}
        >
          {ready ? 'Ready' : 'Go'}
        </button>
      )}
      {light && <span className={`chat-dot light-${light}`} role="img" aria-label={AGENT_LABEL[light]} title={AGENT_LABEL[light]} />}
      <button type="button" className="check-remove work-remove" aria-label={own ? `Delete ${w.title}` : `Take ${key} off`} title={own ? 'Delete it' : 'Take it off (the ticket stays in Jira)'} onClick={remove}>
        ×
      </button>
    </li>
  );
}
