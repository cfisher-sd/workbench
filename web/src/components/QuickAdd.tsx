import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { api } from '../api.ts';

interface Props {
  /** Where you are, e.g. "Settings → Lights", noted on the item unless you untick it. */
  page: string | null;
  close: () => void;
  added: (title: string) => void;
}

/** Drops a Workshop item in from any page, without leaving it. */
export function QuickAdd({ page, close, added }: Props) {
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
      const item = await api.addWorkItem({ title, details, page: notePage ? page : null });
      added(item.title);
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
        <h2 id="quick-add-title">Improve Workbench</h2>
        <p className="muted">Goes on the Workshop list. Enter adds it; ⌘Enter from the details too.</p>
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
            Note that I was on {page}
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim() || busy}>
            {busy ? 'Adding…' : 'Add to Workshop'}
          </button>
        </div>
      </form>
    </div>
  );
}
