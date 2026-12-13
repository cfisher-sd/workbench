import { useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canHold, descendantsOf, type Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { useAction } from '../useAction.ts';

/**
 * A modal over the page: closes on Escape or a click outside. Given `onSubmit`, it's a form. Drawn at the
 * end of the page's body, so nothing in the panel that opened it can show through it.
 */
export function Dialog({ title, role = 'dialog', close, onSubmit, wide = false, children }: { title: ReactNode; role?: 'dialog' | 'alertdialog'; close: () => void; onSubmit?: () => void; wide?: boolean; children: ReactNode }) {
  const props = {
    className: wide ? 'dialog wide' : 'dialog',
    'data-context': typeof title === 'string' ? `Dialog: ${title}` : 'A dialog',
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
  return createPortal(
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
    </div>,
    document.body,
  );
}

/**
 * Names a new project (`parent` null) or a new item inside `parent`, then makes it. What's inside starts
 * as a thread; whatever it goes in holds something now, so a thread becomes an initiative.
 */
export function NewItemDialog({ parent, close, made }: { parent: Item | null; close: () => void; made: (item: Item) => void }) {
  const [title, setTitle] = useState('');
  const { busy, error, run } = useAction();
  const submit = async () => {
    if (!title.trim() || busy) return;
    const item = await run(() => api.addItem({ kind: parent ? 'thread' : 'project', title, parentId: parent?.id ?? null }));
    if (item) made(item);
  };
  return (
    <Dialog title={parent ? <>Add to {parent.title}</> : 'New project'} close={close} onSubmit={() => void submit()}>
      <label className="field">
        <span>Name</span>
        <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={parent ? 'e.g. Pick the swap UI' : 'e.g. Snap'} />
      </label>
      <p className="muted small">
        {!parent
          ? 'A folder in the projects folder; what you add to it goes inside.'
          : parent.kind === 'thread'
            ? `A folder inside it. ${parent.title} becomes an initiative, holding it.`
            : 'A folder inside it: a thread, until something is added to it in turn.'}
      </p>
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!title.trim() || busy}>
          {busy ? 'Adding…' : 'Add'}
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

/** Asks for a name, then hands it to `save` (which closes it, or throws to show why not). */
export function NameDialog({ title, label = 'Name', placeholder, hint, submit = 'Add', close, save }: { title: ReactNode; label?: string; placeholder?: string; hint?: string; submit?: string; close: () => void; save: (name: string) => Promise<unknown> | void }) {
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  const go = async () => {
    if (!name.trim() || busy) return;
    if ((await run(async () => (await save(name.trim()), true))) === true) close();
  };
  return (
    <Dialog title={title} close={close} onSubmit={() => void go()}>
      <label className="field">
        <span>{label}</span>
        <input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={placeholder} />
      </label>
      {hint && <p className="muted small">{hint}</p>}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!name.trim() || busy}>
          {submit}
        </button>
      </div>
    </Dialog>
  );
}

/** Asks before something is removed: `yes` names the button that does it. */
export function ConfirmDialog({ title, children, yes = 'Delete', close, confirm }: { title: ReactNode; children?: ReactNode; yes?: string; close: () => void; confirm: () => Promise<unknown> | void }) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title={title} role="alertdialog" close={close}>
      {children}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" autoFocus onClick={close}>
          Cancel
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void run(async () => (await confirm(), true)).then((ok) => ok && close())}>
          {yes}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Asks for a link and hands it to `save`. `jira`: a Jira key or link, nothing else. Otherwise a web link
 * with an optional name (without one, it's named from its address, or for a Jira ticket its summary).
 */
export function LinkDialog({ title, jira, close, save }: { title: ReactNode; jira?: boolean; close: () => void; save: (url: string, name: string) => Promise<unknown> }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  const go = async () => {
    if (!url.trim() || busy) return;
    if ((await run(async () => (await save(url.trim(), name.trim()), true))) === true) close();
  };
  return (
    <Dialog title={title} close={close} onSubmit={() => void go()}>
      <label className="field">
        <span>{jira ? 'Jira key or link' : 'Link'}</span>
        <input autoFocus value={url} maxLength={2000} onChange={(e) => setUrl(e.target.value)} placeholder={jira ? 'SNAP-123, or paste its link' : 'https://…'} />
      </label>
      {!jira && (
        <label className="field">
          <span>Name (optional)</span>
          <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Named from its address if you leave this" />
        </label>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!url.trim() || busy}>
          {busy ? 'Adding…' : 'Add'}
        </button>
      </div>
    </Dialog>
  );
}
