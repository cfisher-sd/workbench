import { useEffect, useState } from 'react';
import { parseJiraRef, type Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { showItem } from '../route.ts';

/** What you've typed so far, kept per thread until it starts. */
interface Typed {
  title: string;
  brief: string;
  ticket: string;
}
const EMPTY: Typed = { title: '', brief: '', ticket: '' };
const keyFor = (id: string) => `workbench.defineWork.${id}`;

function load(id: string): Typed {
  try {
    const t = JSON.parse(localStorage.getItem(keyFor(id)) ?? 'null') as Partial<Typed> | null;
    return t ? { title: String(t.title ?? ''), brief: String(t.brief ?? ''), ticket: String(t.ticket ?? '') } : EMPTY;
  } catch {
    return EMPTY;
  }
}

/**
 * A thread's or initiative's Work while it has no work items: one press, **Define the work**, opens a
 * form for its first work item (what to do and a brief, plus its Jira ticket where the project uses
 * Jira, which it then needs). **Okay, start work** makes it, ready to go (entering it is enough to get
 * going), and opens it. What you type is kept as you type, so leaving it and coming back finds it there.
 * With no Jira involved, **Quick start work** beside it skips the form: the concept (its title and
 * description) becomes the work item, ready to go, and opens.
 */
export function DefineWork({ item, own, onError }: { item: Item; own: boolean; onError: (m: string | null) => void }) {
  const [typed, setTyped] = useState<Typed>(() => load(item.id));
  const begun = typed.title.trim() !== '' || typed.brief.trim() !== '' || typed.ticket.trim() !== '';
  // Open by itself when there's something kept from before.
  const [open, setOpen] = useState(begun);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (begun) localStorage.setItem(keyFor(item.id), JSON.stringify(typed));
    else localStorage.removeItem(keyFor(item.id));
  }, [item.id, typed, begun]);
  const set = (p: Partial<Typed>) => setTyped((t) => ({ ...t, ...p }));

  const ticketText = typed.ticket.trim();
  const ticketOk = own || parseJiraRef(ticketText) !== null;
  const canStart = !busy && (own ? typed.title.trim() !== '' : ticketOk);
  const why = own ? (typed.title.trim() ? null : 'Say what the work is') : !ticketText ? 'It needs its Jira ticket first' : ticketOk ? null : 'That isn’t a Jira key (SNAP-123) or a Jira link';

  const done = (w: Item) => {
    setTyped(EMPTY);
    localStorage.removeItem(keyFor(item.id));
    showItem(w.id);
  };
  const start = async () => {
    if (!canStart) return;
    setBusy(true);
    try {
      done(await api.defineWork(item.id, { title: typed.title, brief: typed.brief, ticket: own ? '' : ticketText }));
      onError(null);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // No ticket yet: keep it as a draft work item, whose inspector creates the ticket.
  const draft = async () => {
    setBusy(true);
    try {
      const w = await api.addItem({ kind: 'task', title: typed.title.trim(), notes: typed.brief, parentId: item.id, workItem: true });
      await api.updateItem(item.id, { reached: 'execution' });
      onError(null);
      done(w);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // No Jira: the concept itself is the work. Its title and description become the work item's, ready to go.
  const quickStart = async () => {
    setBusy(true);
    try {
      done(await api.defineWork(item.id, { title: item.title, brief: item.notes, ticket: '' }));
      onError(null);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className={`define-work${own ? ' define-work-pair' : ''}`}>
        <button type="button" className="define-work-open" onClick={() => setOpen(true)} title={own ? 'Say what the work is, and its agent can start' : 'Say what the work is and give its Jira ticket, and its agent can start'}>
          Define the work
        </button>
        {own && (
          <button type="button" className="define-work-open define-work-quick" disabled={busy} onClick={() => void quickStart()} title={`Start work on the concept as it is: a work item “${item.title}”, briefed with its description, ready to go`}>
            {busy ? 'Starting…' : 'Quick start work'}
          </button>
        )}
      </div>
    );
  }
  return (
    <form
      className="define-work define-work-form"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <h4 className="define-work-head">Define the work</h4>
      {!own && (
        <label className="field">
          <span>Jira ticket</span>
          <input autoFocus value={typed.ticket} placeholder="SNAP-123 or its link" onChange={(e) => set({ ticket: e.target.value })} aria-invalid={ticketText !== '' && !ticketOk} />
        </label>
      )}
      <label className="field">
        <span>{own ? 'What’s the work?' : 'What’s the work? (blank: the ticket’s summary)'}</span>
        <input autoFocus={own} value={typed.title} placeholder="What to do, in a line" onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label className="field">
        <span>Brief for its agent</span>
        <textarea className="grow" rows={3} value={typed.brief} placeholder="The goal, the approach, what to read, what’s out of scope, how to know it’s done" onChange={(e) => set({ brief: e.target.value })} />
      </label>
      <div className="row-actions">
        <button type="submit" className="btn primary" disabled={!canStart} title={why ?? 'Make it, ready to go: the work queue may start its agent, or start it yourself from it'}>
          Okay, start work
        </button>
        <button type="button" className="btn small" onClick={() => setOpen(false)} title="Fold it away: what you typed is kept">
          Not now
        </button>
        {begun && (
          <button type="button" className="btn small danger-quiet" onClick={() => setTyped(EMPTY)} title="Clear what you typed">
            Clear
          </button>
        )}
        {!own && !ticketText && typed.title.trim() !== '' && (
          <button type="button" className="link-btn inline define-work-draft" disabled={busy} onClick={() => void draft()} title="Keep it as a draft work item and create its Jira ticket from it">
            No ticket yet? Keep it as a draft
          </button>
        )}
      </div>
      {why && begun && <p className="muted small">{why}.</p>}
    </form>
  );
}
