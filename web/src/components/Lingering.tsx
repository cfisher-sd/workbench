import { useEffect, useState } from 'react';
import { tickedByDefault, type LingerKind, type Lingering, type LingeringFile } from '../../../shared/lingering.ts';
import { api } from '../api.ts';
import { showItem } from '../route.ts';

const GROUPS: { kind: LingerKind; title: string; hint: string }[] = [
  { kind: 'noise', title: 'Unity noise', hint: 'Unity changed these by itself as it ran. Ticked to throw away.' },
  { kind: 'unsure', title: 'Unsure', hint: 'Often Unity’s churn too, but look first.' },
  { kind: 'work', title: 'Maybe work', hint: 'Code, data, or files its branch changed. Keep unless you’re sure.' },
];

/**
 * The checkout's lingering changes, as a prompt: shown when no agent works there or the one there is done
 * (`always`: whatever the agent's doing). Nothing waits on it. Each file is in its group, ticked by how
 * sure Workbench is that it's junk; what you throw away is saved as a patch first, to bring back.
 */
export function LingeringPanel({ envId, envName, changes, always = false }: { envId: string; envName: string; changes: number | null; always?: boolean }) {
  const [found, setFound] = useState<Lingering | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = () =>
    api.lingering(envId).then(
      (l) => {
        setFound(l);
        setTicked(new Set(l.files.filter(tickedByDefault).map((f) => f.path)));
      },
      () => setFound(null),
    );
  // Asked again when the number of changed files there changes.
  useEffect(() => void load(), [envId, changes]);
  if (!found) return null;
  const prompt = found.files.length > 0 && (always || !found.holder || found.holder.done !== null);
  if (!prompt && found.discarded.length === 0) return null;

  const flip = (f: string) => setTicked((t) => (t.has(f) ? new Set([...t].filter((x) => x !== f)) : new Set([...t, f])));
  const diff = (f: string) => {
    if (f in open) return setOpen((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== f)));
    setOpen((o) => ({ ...o, [f]: null }));
    api.lingeringDiff(envId, f).then(
      (d) => setOpen((o) => ({ ...o, [f]: d.text || '(no changes left)' })),
      (err: unknown) => setOpen((o) => ({ ...o, [f]: `Couldn’t show it (${err instanceof Error ? err.message : String(err)})` })),
    );
  };
  const act = async (p: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await p();
      setNote(done);
      setOpen({});
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const row = (f: LingeringFile) => {
    const cut = f.path.lastIndexOf('/');
    return (
      <li key={f.path}>
        <label className="linger-row">
          <input type="checkbox" checked={ticked.has(f.path)} onChange={() => flip(f.path)} disabled={busy} />
          <span className="linger-name">
            <strong>{f.path.slice(cut + 1)}</strong>
            <span className="muted"> {cut > 0 ? f.path.slice(0, cut) : ''}</span>
          </span>
          <span className="linger-count">
            {f.status === 'D' ? 'deleted' : (
              <>
                <span className="good">+{f.added}</span> <span className="bad">−{f.removed}</span>
              </>
            )}
          </span>
          <button type="button" className="link-btn inline" onClick={(e) => (e.preventDefault(), diff(f.path))}>
            {f.path in open ? 'Hide' : 'Diff'}
          </button>
        </label>
        <p className="linger-why muted small">{f.why}</p>
        {f.path in open && <pre className="linger-diff">{open[f.path] ?? 'Loading…'}</pre>}
      </li>
    );
  };

  return (
    <section className="lingering" aria-label={`Lingering changes in ${envName}`}>
      {prompt && (
        <>
          <h3>Lingering changes in {envName}</h3>
          <p className="small">
            {found.holder ? (
              <>
                <button type="button" className="link-btn inline holder-link" onClick={() => found.holder?.itemId && showItem(found.holder.itemId)}>
                  {found.holder.label}
                </button>
                {found.holder.done ? ` is done because ${found.holder.done}.` : '’s agent works here.'}{' '}
              </>
            ) : (
              'No agent works here. '
            )}
            {found.files.length === 1 ? 'This change is' : `These ${found.files.length} changes are`} still in {envName}
            {found.branch ? ` on ${found.branch}` : ''}. Throwing them away saves them first, so you can bring them back for 30 days.
          </p>
          {GROUPS.map((g) => {
            const list = found.files.filter((f) => f.kind === g.kind);
            if (list.length === 0) return null;
            return (
              <div key={g.kind} className={`linger-group linger-${g.kind}`}>
                <h4>
                  {g.title} <span className="count">{list.length}</span>
                </h4>
                <p className="muted small">{g.hint}</p>
                <ul>{list.map(row)}</ul>
              </div>
            );
          })}
          <div className="linger-actions">
            <button type="button" className="btn small danger" disabled={busy || ticked.size === 0} onClick={() => void act(() => api.discard(envId, [...ticked]), `Threw away ${ticked.size} file${ticked.size === 1 ? '' : 's'}. They’re saved below if you need them back.`)}>
              {busy ? 'Working…' : `Throw away ${ticked.size} ticked`}
            </button>
            <span className="muted small">The rest stay as they are.</span>
          </div>
        </>
      )}
      {note && <p className="small test-done">{note}</p>}
      {error && <p className="error small">{error}</p>}
      {found.discarded.length > 0 && (
        <details className="linger-saved">
          <summary className="small">Thrown away before ({found.discarded.length})</summary>
          <ul>
            {found.discarded.map((d) => (
              <li key={d.name} className="small">
                <span>
                  {new Date(d.at).toLocaleString()} · {d.files.length} file{d.files.length === 1 ? '' : 's'}
                  {d.branch ? ` from ${d.branch}` : ''}
                </span>{' '}
                <button type="button" className="link-btn inline" disabled={busy} title={d.files.join('\n')} onClick={() => void act(() => api.restoreDiscarded(envId, d.name), 'Brought back.')}>
                  Bring back
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
