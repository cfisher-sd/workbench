import { descendantsOf, lifecycleOf, LIFECYCLES, type Item } from '../../../shared/items.ts';

/** How many open threads under an item are at each stage. */
export function StageCounts({ items, id }: { items: readonly Item[]; id: string }) {
  const threads = descendantsOf(items, id).filter((i) => i.kind === 'thread' && i.status === 'open');
  if (threads.length === 0) return null;
  return (
    <span className="stage-counts" title="Open threads by stage">
      {LIFECYCLES.map(({ stage, title }) => {
        const n = threads.filter((e) => lifecycleOf(e) === stage).length;
        return n > 0 ? (
          <span key={stage} className={`stage-chip stage-${stage}`}>
            {n} {title.toLowerCase()}
          </span>
        ) : null;
      })}
    </span>
  );
}
