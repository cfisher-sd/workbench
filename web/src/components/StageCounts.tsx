import { descendantsOf, stageOf, STAGE_TITLES, type Item, type ItemStage } from '../../../shared/items.ts';

const ORDER: readonly ItemStage[] = ['parent', 'concept', 'exploration', 'execution'];

/** How many open threads and initiatives under an item are at each stage. */
export function StageCounts({ items, id }: { items: readonly Item[]; id: string }) {
  const threads = descendantsOf(items, id).filter((i) => (i.kind === 'thread' || i.kind === 'initiative') && i.status === 'open');
  if (threads.length === 0) return null;
  return (
    <span className="stage-counts" title="Open threads and initiatives by stage">
      {ORDER.map((stage) => {
        const title = STAGE_TITLES[stage];
        const n = threads.filter((e) => stageOf(e) === stage).length;
        return n > 0 ? (
          <span key={stage} className={`stage-chip stage-${stage}`}>
            {n} {title.toLowerCase()}
          </span>
        ) : null;
      })}
    </span>
  );
}
