import type { ItemLink } from '../../../shared/items.ts';
import { useTicket } from '../jiraContext.ts';

/** A row of chips for an item's links: Jira tickets with their live status, web links, agent sessions. */
export function LinkChips({ links, onRemove }: { links: readonly ItemLink[]; onRemove?: (id: string) => void }) {
  if (links.length === 0) return null;
  return (
    <span className="chips">
      {links.map((l) => (
        <Chip key={l.id} link={l} onRemove={onRemove} />
      ))}
    </span>
  );
}

function Chip({ link: l, onRemove }: { link: ItemLink; onRemove?: (id: string) => void }) {
  const ticket = useTicket(l.type === 'jira' ? l.key : '');
  const text = l.type === 'jira' ? l.key : l.type === 'url' ? l.label : 'Agent session';
  const href = l.type === 'jira' ? (ticket?.url ?? l.url) : l.type === 'url' ? l.url : '#/agents';
  const title =
    l.type === 'jira' && ticket
      ? ticket.missing
        ? `${l.key}: Jira can’t find this ticket, or you can’t see it`
        : `${ticket.summary} · ${ticket.status}${ticket.assignee ? ` · ${ticket.assignee}` : ' · unassigned'}`
      : undefined;
  return (
    <span className={`chip chip-${l.type}${ticket ? ` cat-${ticket.missing ? 'missing' : ticket.category}` : ''}`} title={title}>
      {href ? (
        <a href={href} {...(l.type === 'session' ? {} : { target: '_blank', rel: 'noreferrer noopener' })}>
          {text}
        </a>
      ) : (
        <span>{text}</span>
      )}
      {ticket && <span className="chip-status">{ticket.missing ? 'not found' : ticket.status}</span>}
      {onRemove && (
        <button type="button" className="chip-x" aria-label={`Unlink ${text}`} onClick={() => onRemove(l.id)}>
          ×
        </button>
      )}
    </span>
  );
}
