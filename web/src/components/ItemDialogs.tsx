import { useState, type FormEvent, type ReactNode } from 'react';
import { canHold, descendantsOf, type Item, type ItemKind } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { useAction } from '../useAction.ts';

/** A modal over the page: closes on Escape or a click outside. Given `onSubmit`, it's a form. */
function Dialog({ title, role = 'dialog', close, onSubmit, children }: { title: ReactNode; role?: 'dialog' | 'alertdialog'; close: () => void; onSubmit?: () => void; children: ReactNode }) {
  const props = {
    className: 'dialog',
    role,
    'aria-modal': true,
    'aria-labelledby': 'dialog-title',
    onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
    onKeyDown: (e: { key: string; stopPropagation: () => void }) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    },
  };
  const body = (
    <>
      <h2 id="dialog-title">{title}</h2>
      {children}
    </>
  );
  return (
    <div className="overlay" onClick={close}>
      {onSubmit ? (
        <form
          {...props}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          {body}
        </form>
      ) : (
        <div {...props}>{body}</div>
      )}
    </div>
  );
}

const NEW_KINDS: { kind: ItemKind; label: string; hint: string; example: string }[] = [
  { kind: 'project', label: 'Project', hint: 'A folder in the projects folder, with its initiatives and threads as folders inside it.', example: 'e.g. Snap' },
  { kind: 'initiative', label: 'Initiative', hint: 'A folder inside it, for a body of work: its threads go inside.', example: 'e.g. Draft swap' },
  { kind: 'thread', label: 'Thread', hint: 'A folder for one piece of work, from idea (concept) through exploration to execution.', example: 'e.g. Pick the swap UI' },
];

/** Names a new project (`parent` null) or a new initiative or thread under `parent`, picking which when there's a choice, then makes it. */
export function NewItemDialog({ parent, close, made }: { parent: Item | null; close: () => void; made: (item: Item) => void }) {
  const kinds = NEW_KINDS.filter((k) => (parent ? canHold(parent.kind, k.kind) : k.kind === 'project'));
  const [kind, setKind] = useState<ItemKind>(kinds[0]!.kind);
  const [title, setTitle] = useState('');
  const { busy, error, run } = useAction();
  const chosen = kinds.find((k) => k.kind === kind) ?? kinds[0]!;
  const label = (k: ItemKind) => (k === 'initiative' && parent?.kind === 'initiative' ? 'Sub-initiative' : NEW_KINDS.find((x) => x.kind === k)!.label);
  const submit = async () => {
    if (!title.trim() || busy) return;
    const item = await run(() => api.addItem({ kind: chosen.kind, title, parentId: parent?.id ?? null }));
    if (item) made(item);
  };
  return (
    <Dialog title={parent ? <>Add to {parent.title}</> : 'New project'} close={close} onSubmit={() => void submit()}>
      {kinds.length > 1 && (
        <div className="kind-choice" role="radiogroup" aria-label="What to add">
          {kinds.map((k) => (
            <button key={k.kind} type="button" role="radio" aria-checked={k.kind === chosen.kind} className={`kind-option${k.kind === chosen.kind ? ' on' : ''}`} onClick={() => setKind(k.kind)}>
              {label(k.kind)}
            </button>
          ))}
        </div>
      )}
      <label className="field">
        <span>{kinds.length > 1 ? 'Name' : `${label(chosen.kind)} name`}</span>
        <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={chosen.example} />
      </label>
      <p className="muted small">{chosen.hint}</p>
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!title.trim() || busy}>
          {busy ? 'Adding…' : `Add ${label(chosen.kind).toLowerCase()}`}
        </button>
      </div>
    </Dialog>
  );
}

/** Renames an item; for a project, initiative or thread its folder is renamed to match. */
export function RenameDialog({ item, close }: { item: Item; close: () => void }) {
  const [title, setTitle] = useState(item.title);
  const { busy, error, run } = useAction();
  const changed = title.trim() !== '' && title.trim() !== item.title;
  const submit = async () => {
    if (!changed || busy) return;
    if (await run(() => api.updateItem(item.id, { title: title.trim() }))) close();
  };
  return (
    <Dialog title={`Rename ${item.kind}`} close={close} onSubmit={() => void submit()}>
      <label className="field">
        <span>Name</span>
        <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
      </label>
      {item.kind !== 'task' && <p className="muted small">Its folder is renamed to match.</p>}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!changed || busy}>
          {busy ? 'Renaming…' : 'Rename'}
        </button>
      </div>
    </Dialog>
  );
}

/** Asks before deleting an item, saying what goes with it and where its tracked tasks end up. */
export function DeleteDialog({ item, items, close, done }: { item: Item; items: readonly Item[]; close: () => void; done: () => void }) {
  const { busy, error, run } = useAction();
  const below = descendantsOf(items, item.id);
  const folders = below.filter((i) => i.kind !== 'task');
  const tasks = below.filter((i) => i.kind === 'task');
  // Where its tasks go: the nearest item above that stays and can hold them, else the top level (as the server does).
  let home = items.find((i) => i.id === item.parentId);
  while (home && !canHold(home.kind, 'task')) home = items.find((i) => i.id === home!.parentId);
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const inside = [
    ...(folders.length > 0 ? [count(folders.length, 'initiative or thread', 'initiatives and threads')] : []),
    ...(item.files.length > 0 ? [count(item.files.length, 'file')] : []),
  ];
  const confirm = async () => {
    if ((await run(() => api.deleteItem(item.id))) !== undefined) done();
  };
  return (
    <Dialog title={`Delete ${item.title}?`} role="alertdialog" close={close}>
      {item.kind === 'task' ? (
        <p>It’s gone for good.</p>
      ) : (
        <>
          <p>
            Its folder goes to <code>.trash</code> in the projects folder{inside.length > 0 ? `, with everything in it (${inside.join(', ')})` : ''}. You can get it back from there.
          </p>
          {tasks.length > 0 && (
            <p className="muted small">
              Its {count(tasks.length, 'tracked task')} move{tasks.length === 1 ? 's' : ''} {home ? `to ${home.title}` : 'to the Tasks tab'}.
            </p>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" autoFocus onClick={close}>
          Keep it
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm()}>
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </Dialog>
  );
}
