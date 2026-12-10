import { createContext, useContext, useState } from 'react';
import type { TodayTag } from '../../shared/plan.ts';
import { api } from './api.ts';

/** What you tagged for today, from the plan's state; any page's + Today button reads it. */
export const TodayTags = createContext<readonly TodayTag[]>([]);

/** + Today: puts it on today's plan (and every plan after, until you're done with it). Pressed again, untags it. */
export function TodayButton({ refId, onError }: { refId: string; onError?: (m: string) => void }) {
  const tags = useContext(TodayTags);
  const [busy, setBusy] = useState(false);
  const tag = tags.find((t) => t.ref === refId);
  const press = async () => {
    setBusy(true);
    try {
      await (tag ? api.untagToday(refId) : api.tagToday(refId));
    } catch (e) {
      if (onError) onError((e as Error).message);
      else alert((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <button
      type="button"
      className={`btn small today-btn${tag ? ' on' : ''}`}
      aria-pressed={tag !== undefined}
      disabled={busy}
      title={tag ? `On today’s plan${tag.day !== localToday() ? ` since ${tag.day}` : ''}: press to take it off` : 'Put it on today’s plan'}
      onClick={() => void press()}
    >
      {tag ? '★ Today' : '+ Today'}
    </button>
  );
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
