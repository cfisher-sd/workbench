import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { api } from '../api.ts';

interface Props {
  /** Where you are (the page, the item open there, the panel you last pressed), noted unless you untick it. */
  context: string | null;
  /** The project it goes to (its setup says quick add files there); null: the Workshop list. */
  into: string | null;
  close: () => void;
  added: (title: string, where: string) => void;
}

/** Drops an idea in from any page, without leaving it: into the inbox project, else the Workshop list. */
export function QuickAdd({ context, into, close, added }: Props) {
  const page = context;
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [notePage, setNotePage] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!title.trim() || busy) {
      return;
    }
    setBusy(true);
    try {
      const r = await api.quickAdd({ title, details, context: notePage ? page : null });
      added(r.title, r.where);
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && e.metaKey) {
      void submit();
    }
  };

  return (
    <div className="overlay" onClick={close}>
      <form
        className="dialog quick-add"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-add-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        onSubmit={submit}
      >
        <h2 id="quick-add-title">Quick add</h2>
        <p className="muted">{into ? `A task in ${into}.` : 'Goes on the Workshop list.'} Enter adds it; ⌘Enter from the details too.</p>
        <label className="field">
          <span>What should change?</span>
          <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Show the week number on Calendar" />
        </label>
        <label className="field">
          <span>Details (optional)</span>
          <textarea rows={5} value={details} onChange={(e) => setDetails(e.target.value)} />
        </label>
        {page && (
          <label className="check">
            <input type="checkbox" checked={notePage} onChange={(e) => setNotePage(e.target.checked)} />
            Note where I was: {page}
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim() || busy}>
            {busy ? 'Adding…' : `Add to ${into ?? 'Workshop'}`}
          </button>
        </div>
      </form>
    </div>
  );
}
