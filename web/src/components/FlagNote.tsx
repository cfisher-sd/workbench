import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';

/** A flag on an item (Jira reopened it), until you say you've seen it. */
export function FlagNote({ item }: { item: Item }) {
  if (!item.flag) return null;
  return (
    <div className="flag-note" role="status">
      <span>⚑ {item.flag.text}</span>
      <button type="button" className="btn small" onClick={() => void api.clearFlag(item.id).catch(() => {})}>
        Got it
      </button>
    </div>
  );
}
