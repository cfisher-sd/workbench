import type { Item } from '../../../shared/items.ts';

/** An item's history, newest first: the panel the inspector's History tab opens. */
export function HistoryPanel({ item }: { item: Item }) {
  return (
    <section className="history-panel" aria-label={`${item.title}’s history`}>
      {item.history.length === 0 ? (
        <p className="muted small">Nothing yet.</p>
      ) : (
        <ul>
          {[...item.history].reverse().map((h, i) => (
            <li key={i}>
              <span className="history-at">{new Date(h.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
              <span>{h.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
