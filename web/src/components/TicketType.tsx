import type { ReactNode } from 'react';

/**
 * A ticket's Jira type as a small icon (its name on hover): a Bug's is a red bug, so bugs stand out in a
 * list. Types without an icon of their own show their name.
 */
export function TicketType({ type }: { type: string }) {
  const name = type.trim();
  if (!name) return null;
  const kind = /^bug$/i.test(name) ? 'bug' : /^sub-?task$/i.test(name) ? 'subtask' : /^task$/i.test(name) ? 'task' : /^story$/i.test(name) ? 'story' : /^epic$/i.test(name) ? 'epic' : null;
  if (!kind) return <span className="ticket-type">{name}</span>;
  return (
    <span className={`ticket-type-icon type-${kind}`} role="img" aria-label={name} title={name}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        {ICONS[kind]}
      </svg>
    </span>
  );
}

const ICONS: Record<'bug' | 'task' | 'subtask' | 'story' | 'epic', ReactNode> = {
  bug: (
    <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <ellipse cx="8" cy="9.5" rx="3.6" ry="4.6" fill="currentColor" fillOpacity="0.25" />
      <path d="M8 5.2v8.6" />
      <circle cx="8" cy="3.6" r="1.6" fill="currentColor" stroke="none" />
      <path d="M6.9 2.3 5.6 1M9.1 2.3 10.4 1" />
      <path d="M4.5 7.5 2 6.4M4.4 10H1.6M4.8 12.4 2.4 14M11.5 7.5 14 6.4M11.6 10h2.8M11.2 12.4l2.4 1.6" />
    </g>
  ),
  task: (
    <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="12" height="12" rx="2.5" />
      <path d="m5 8.2 2 2 4-4.4" />
    </g>
  ),
  subtask: (
    <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <rect x="2" y="2" width="7.5" height="7.5" rx="1.8" />
      <rect x="6.5" y="6.5" width="7.5" height="7.5" rx="1.8" fill="currentColor" fillOpacity="0.25" />
    </g>
  ),
  story: (
    <path d="M4 2h8a1 1 0 0 1 1 1v11l-5-3-5 3V3a1 1 0 0 1 1-1Z" fill="currentColor" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  ),
  epic: <path d="M9.5 1.5 3.5 9h4l-1 5.5 6-7.5h-4l1-5.5Z" fill="currentColor" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />,
};
