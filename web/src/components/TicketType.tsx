/** A ticket's Jira type as a small tag; a Bug's is red, so bugs stand out in a list. */
export function TicketType({ type }: { type: string }) {
  if (!type) return null;
  const bug = /^bug$/i.test(type.trim());
  return <span className={`ticket-type${bug ? ' type-bug' : ''}`}>{type}</span>;
}
