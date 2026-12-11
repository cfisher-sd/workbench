import { useState, type FormEvent } from 'react';
import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';

/** One box for adding something inside a project or initiative: it starts as a thread. */
export function AddChild({ parent, onError }: { parent: Item; onError: (m: string | null) => void }) {
  const [title, setTitle] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    void reportTo(onError)(api.addItem({ kind: 'thread', title, parentId: parent.id }).then(() => setTitle('')));
  };
  return (
    <form className="add-child add-row compact" onSubmit={submit}>
      <input aria-label={`Add inside ${parent.title}`} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="Add inside, then Enter" />
    </form>
  );
}
