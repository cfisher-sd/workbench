import type { Item, ItemStage } from '../../../shared/items.ts';
import { stageOf } from '../../../shared/items.ts';

/** Where a project's own icon is served; the time it changed keeps a new one from showing the old. */
export function projectIconUrl(item: Pick<Item, 'id' | 'updatedAt'>): string {
  return `/api/items/${encodeURIComponent(item.id)}/icon?v=${encodeURIComponent(item.updatedAt)}`;
}

/**
 * A project's icon is its own image if it has one (see ProjectSetup.icon), else a box; a thread's or initiative's a needle and thread in its
 * stage's colour (an initiative is a thread that holds others; Parent has a colour of its own).
 */
export function ItemIcon({ item, size = 16 }: { item: Pick<Item, 'id' | 'kind' | 'links' | 'notes' | 'files'> & Partial<Pick<Item, 'setup' | 'updatedAt'>>; size?: number }) {
  if (item.kind === 'task') return null;
  if (item.kind === 'project' && item.setup?.icon) {
    return <img className="item-icon icon-project icon-own" src={projectIconUrl({ id: item.id, updatedAt: item.updatedAt ?? '' })} width={size} height={size} alt="" aria-hidden="true" />;
  }
  const stage: ItemStage | null = item.kind === 'project' ? null : stageOf(item);
  return (
    <svg
      className={`item-icon icon-${item.kind === 'initiative' ? 'thread' : item.kind}${stage ? ` stage-${stage}` : ''}`}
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
      {(item.kind === 'thread' || item.kind === 'initiative') && (
        <>
          <path d="M17 3 7 13" />
          <circle cx="18" cy="2.8" r="0.9" />
          <path d="M7 13c-2.5 2.5-3.5 5-1.5 6.5s4.5-1 6.5-3 4.5-3.5 6-1.5-1 4-3 4.5" />
        </>
      )}
    </svg>
  );
}
