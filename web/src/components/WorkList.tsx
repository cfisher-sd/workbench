import { TicketType } from './TicketType.tsx';
import { useContext, useState, type DragEvent } from 'react';
import { chatLight, type ChatLight } from '../../../shared/chatLights.ts';
import { workSession, type Repo, type Session } from '../../../shared/agents.ts';
import { isDraft, workItemsOf, type Item } from '../../../shared/items.ts';
import { WORK_BUCKETS, workBucket, workMoveDelta, type WorkBucket } from '../../../shared/work.ts';
import { api } from '../api.ts';
import { JiraTickets } from '../jiraContext.ts';
import { showItem } from '../route.ts';
import { reportTo } from '../useAction.ts';
import { ConfirmDialog } from './ItemDialogs.tsx';
import { WorkInspector } from './WorkInspector.tsx';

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
 * (the ticket stays in Jira). While there's only one, the thread's Work is that work item itself, everything
 * its own inspector shows, in one panel (see WorkSolo), with a button to add another; a second brings the buckets.
 */
export function WorkList({
  item,
  items,
  sessions,
  repos,
  onError,
  addAnother,
}: {
  item: Item;
  items: readonly Item[];
  sessions: readonly Session[];
  repos: readonly Repo[];
  onError: (m: string | null) => void;
  /** Starts adding a second work item, from the lone one's panel; none while it can't take more (closed). */
  addAnother?: (() => void) | undefined;
}) {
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

  const confirm = removing && (
    <ConfirmDialog title={`Take ${keyOf(removing)} off “${item.title}”?`} yes="Take it off" close={() => setRemoving(null)} confirm={() => reportTo(onError)(api.deleteItem(removing.id))}>
      <p className="muted small">{hasTicket(removing) ? 'The ticket stays in Jira; the agent session, if it has one, stays on the Agents tab.' : 'It’s deleted; the agent session, if it has one, stays on the Agents tab.'}</p>
    </ConfirmDialog>
  );

  // Only one: it's the thread's work, shown whole as one panel; a second brings the buckets.
  if (work.length === 1) {
    const w = work[0]!;
    return (
      <>
        <WorkSolo w={w} items={items} bucket={bucketOf(w)} session={workSession(sessions, w.id)} repos={repos} onError={onError} remove={() => setRemoving(w)} addAnother={addAnother} />
        {confirm}
      </>
    );
  }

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
      {confirm}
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

/** What a work item's card (or a lone work item's panel) shows, worked out once for both. */
function useCardFacts(w: Item, items: readonly Item[], bucket: WorkBucket, session: Session | null) {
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
  return { key, known, light, own, draft, ready, canGo, where };
}

/** Go (or Ready, pressed to take it back) on a work item not yet started. */
function GoButton({ w, ready, onError }: { w: Item; ready: boolean; onError: (m: string | null) => void }) {
  return (
    <button
      type="button"
      className={`work-go${ready ? ' is-on' : ''}`}
      aria-pressed={ready}
      title={ready ? 'Ready to go: the work queue may start its agent. Press to take it back to To do' : 'Go: its brief is set, so mark it ready to go and the work queue may start its agent'}
      onClick={() => void reportTo(onError)(api.updateItem(w.id, { stage: ready ? 'todo' : 'ready' }))}
    >
      {ready ? 'Ready' : 'Go'}
    </button>
  );
}

/**
 * A thread's only work item, as one panel in place of a bucket of one, and as much as its own inspector:
 * a head saying where it stands (its bucket, its colour down the panel's edge, and what its agent is doing,
 * in words), Open (its agent, beside it) and ×; then everything the work item's inspector shows (its ticket
 * or where it stands, pull requests, clarifications, the brief to edit, its agent's branch, PR and Push);
 * then a button to add another work item, which brings the buckets back.
 */
function WorkSolo({
  w,
  items,
  bucket,
  session,
  repos,
  onError,
  remove,
  addAnother,
}: {
  w: Item;
  items: readonly Item[];
  bucket: WorkBucket;
  session: Session | null;
  repos: readonly Repo[];
  onError: (m: string | null) => void;
  remove: () => void;
  addAnother?: (() => void) | undefined;
}) {
  const { key, light, own, draft, ready } = useCardFacts(w, items, bucket, session);
  const status = draft ? 'Draft' : ready ? 'Ready to go' : (WORK_BUCKETS.find((b) => b.bucket === bucket)?.title ?? '');
  return (
    <div className={`work-solo bucket-${bucket}${w.status !== 'open' ? ' is-done' : ''}${draft ? ' is-draft' : ''}${ready ? ' is-ready' : ''}`} aria-label={`Work item: ${w.title}`}>
      <div className="work-solo-head">
        <span className="work-solo-status">{own || draft ? 'Work item' : key} · {status}</span>
        {light ? (
          <span className="work-solo-agent">
            <span className={`chat-dot light-${light}`} aria-hidden="true" />
            {AGENT_LABEL[light]}
          </span>
        ) : (
          <span className="work-solo-agent">No agent yet</span>
        )}
        <button type="button" className="btn small work-solo-open" onClick={() => showItem(w.id)} title={session ? 'Open it with its agent beside it' : 'Open it with its agent’s panel beside it, to start the agent'}>
          {session ? 'Open its agent' : 'Open it'}
        </button>
        <button type="button" className="check-remove work-remove" aria-label={own ? `Delete ${w.title}` : `Take ${key} off`} title={own ? 'Delete it' : 'Take it off (the ticket stays in Jira)'} onClick={remove}>
          ×
        </button>
      </div>
      {/* No thread: it's in its thread already, so the "one of the work items of" lines would only repeat it. */}
      <WorkInspector item={w} items={items} thread={null} session={session} repos={repos} onError={onError} inline />
      {addAnother && (
        <div className="work-solo-foot">
          <button type="button" className="btn small work-add-another" onClick={addAnother} title="Add a second work item: Work then shows them as cards in buckets">
            + Add another work item
          </button>
        </div>
      )}
    </div>
  );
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
  const { key, known, light, own, draft, ready, canGo, where } = useCardFacts(w, items, bucket, session);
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
      {canGo && <GoButton w={w} ready={ready} onError={onError} />}
      {light && <span className={`chat-dot light-${light}`} role="img" aria-label={AGENT_LABEL[light]} title={AGENT_LABEL[light]} />}
      <button type="button" className="check-remove work-remove" aria-label={own ? `Delete ${w.title}` : `Take ${key} off`} title={own ? 'Delete it' : 'Take it off (the ticket stays in Jira)'} onClick={remove}>
        ×
      </button>
    </li>
  );
}
