import type { CSSProperties } from 'react';
import type { Item, Lifecycle } from '../../../shared/items.ts';
import { lifecycleOf } from '../../../shared/items.ts';
import { lookOf } from '../../../shared/look.ts';

/**
 * A project's, initiative's or thread's icon: a box, a flag, a needle and thread. A project and an
 * initiative are drawn in their own colour; a thread in its stage's.
 */
export function ItemIcon({ item, size = 16 }: { item: Pick<Item, 'id' | 'kind' | 'lifecycle' | 'links' | 'notes' | 'files'>; size?: number }) {
  if (item.kind === 'task') return null;
  const stage: Lifecycle | null = item.kind === 'thread' ? lifecycleOf(item) : null;
  const style = (stage ? {} : { '--look-hue': lookOf(item.id).hue }) as CSSProperties;
  return (
    <svg
      className={`item-icon icon-${item.kind}${stage ? ` stage-${stage}` : ''}`}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {item.kind === 'project' && (
        <>
          <rect x="3" y="4" width="18" height="5" rx="1.5" />
          <path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9" />
          <path d="M10 13h4" />
        </>
      )}
      {item.kind === 'initiative' && (
        <>
          <path d="M5 21V4" />
          <path d="M5 4h11l-2 4 2 4H5" fill="currentColor" fillOpacity={0.25} />
        </>
      )}
      {item.kind === 'thread' && (
        <>
          <path d="M17 3 7 13" />
          <circle cx="18" cy="2.8" r="0.9" />
          <path d="M7 13c-2.5 2.5-3.5 5-1.5 6.5s4.5-1 6.5-3 4.5-3.5 6-1.5-1 4-3 4.5" />
        </>
      )}
    </svg>
  );
}
