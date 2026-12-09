import { TAB_LABELS, TAB_PLANS } from '../../../shared/tabs.ts';
import type { TabId } from '../../../shared/types.ts';

export function Placeholder({ tab }: { tab: TabId }) {
  const plan = TAB_PLANS[tab] ?? { phase: 'Later', does: 'Not planned yet.' };
  return (
    <section className="page">
      <h1>{TAB_LABELS[tab]}</h1>
      <div className="card placeholder">
        <p className="eyebrow">{plan.phase}</p>
        <p>{plan.does}</p>
        <p className="muted">Not built yet. Its light can be tested from Settings → Lights.</p>
      </div>
    </section>
  );
}
