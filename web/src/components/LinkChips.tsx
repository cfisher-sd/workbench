import type { ItemLink } from '../../../shared/items.ts';

/** A row of chips for an item's links: Jira keys, web links, agent sessions. */
export function LinkChips({ links, onRemove }: { links: readonly ItemLink[]; onRemove?: (id: string) => void }) {
  if (links.length === 0) return null;
  return (
    <span className="chips">
      {links.map((l) => {
        const text = l.type === 'jira' ? l.key : l.type === 'url' ? l.label : 'Agent session';
        const href = l.type === 'jira' ? l.url : l.type === 'url' ? l.url : null;
        return (
          <span key={l.id} className={`chip chip-${l.type}`}>
            {href ? (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {text}
              </a>
            ) : (
              <span title={l.type === 'jira' ? 'Opens in Jira once Jira is connected' : undefined}>{text}</span>
            )}
            {onRemove && (
              <button type="button" className="chip-x" aria-label={`Unlink ${text}`} onClick={() => onRemove(l.id)}>
                ×
              </button>
            )}
          </span>
        );
      })}
    </span>
  );
}
