import { useState, type FormEvent } from 'react';
import { canHold, type Item, type ItemKind } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';

const ADD_KINDS: { kind: ItemKind; label: string; placeholder: string }[] = [
  { kind: 'thread', label: 'Thread', placeholder: 'Add a thread' },
  { kind: 'initiative', label: 'Sub-initiative', placeholder: 'Add a sub-initiative' },
];

/** One box for adding to a project (an initiative) or an initiative (a thread, the default, or a sub-initiative). */
export function AddChild({ parent, onError }: { parent: Item; onError: (m: string | null) => void }) {
  const kinds = parent.kind === 'project' ? [{ kind: 'initiative' as const, label: 'Initiative', placeholder: 'Add an initiative' }] : ADD_KINDS.filter((k) => canHold(parent.kind, k.kind));
  const [kind, setKind] = useState<ItemKind>(kinds[0]?.kind ?? 'thread');
  const [title, setTitle] = useState('');
  const chosen = kinds.find((k) => k.kind === kind) ?? kinds[0];
  if (!chosen) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    void reportTo(onError)(api.addItem({ kind: chosen.kind, title, parentId: parent.id }).then(() => setTitle('')));
  };
  return (
    <form className="add-child add-row compact" onSubmit={submit}>
      {kinds.length > 1 && (
        <select aria-label="What to add" value={chosen.kind} onChange={(e) => setKind(e.target.value as ItemKind)}>
          {kinds.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
      )}
      <input aria-label={chosen.placeholder} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={chosen.placeholder} />
      <button type="submit" className="btn small" disabled={!title.trim()}>
        Add
      </button>
    </form>
  );
}
