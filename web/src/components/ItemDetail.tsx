import { useState } from 'react';
import { canHold, descendantsOf, pathOf, ITEM_KINDS, lifecycleOf, LIFECYCLES, parseJiraRef, type Item, type ItemKind, type Lifecycle, type LinkDraft } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { CreateTicket } from './CreateTicket.tsx';
import { LinkChips } from './LinkChips.tsx';

/** Turns what you typed into a link: a Jira key or Jira URL, or any web link. */
export function linkFromText(text: string): LinkDraft | null {
  const t = text.trim();
  if (!t) return null;
  const isUrl = /^https?:\/\//i.test(t);
  const jira = parseJiraRef(t);
  if (jira && (!isUrl || /atlassian\.net|\/browse\//i.test(t))) return { type: 'jira', key: jira.key, url: jira.url };
  if (isUrl) return { type: 'url', url: t };
  return null;
}

/** An item's description (its notes), saved when you leave the box. */
export function DescriptionField({ item, onError, rows }: { item: Item; onError: (msg: string | null) => void; rows: number }) {
  const [notes, setNotes] = useState(item.notes);
  return (
    <label className="field">
      <span>Description</span>
      <textarea
        rows={rows}
        value={notes}
        placeholder="What it is, and why"
        onChange={(e) => setNotes(e.target.value)}
        onBlur={() => notes !== item.notes && api.updateItem(item.id, { notes }).then(() => onError(null), (e: Error) => onError(e.message))}
      />
    </label>
  );
}

/** Everything about one item, editable: shared by the Projects and Tasks tabs. */
export function ItemDetail({
  item,
  items,
  onError,
  onOpenFile,
  noDelete,
  inspector,
}: {
  item: Item;
  items: readonly Item[];
  onError: (msg: string | null) => void;
  onOpenFile?: (path: string) => void;
  /** Deleting is offered elsewhere (the inspector's footer). */
  noDelete?: boolean;
  /** In the inspector: its name is the last breadcrumb (renamed from there) and its description sits at the top. */
  inspector?: boolean;
}) {
  const [title, setTitle] = useState(item.title);
  const [linkText, setLinkText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => p.then(() => onError(null), (e: Error) => onError(e.message));

  const below = new Set(descendantsOf(items, item.id).map((i) => i.id));
  const parents = items.filter((i) => canHold(i.kind, item.kind) && i.id !== item.id && !below.has(i.id) && (i.status === 'open' || i.id === item.parentId));
  const children = items.filter((i) => i.parentId === item.id);
  const hasChildren = children.length > 0;
  const parentKind = items.find((i) => i.id === item.parentId)?.kind ?? null;
  // What it could become where it is, with what it holds: never a project, which only you make.
  const kinds = ITEM_KINDS.filter((k) => k !== 'project' && canHold(parentKind, k) && children.every((c) => canHold(k, c.kind)));
  const big = item.kind !== 'task';
  const autoStage = lifecycleOf({ ...item, lifecycle: null });

  const addLink = () => {
    const link = linkFromText(linkText);
    if (!link) {
      onError('Paste a Jira key (SNAP-123), a Jira link, or a web link.');
      return;
    }
    void act(api.addLink(item.id, link)).then(() => setLinkText(''));
  };

  return (
    <div className="item-detail">
      {!inspector && (
        <>
          <DescriptionField item={item} onError={onError} rows={big ? 6 : 3} />
          <label className="field">
            <span>Title</span>
            <input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== item.title && act(api.updateItem(item.id, { title }))} />
          </label>
        </>
      )}
      <div className="detail-row">
        {item.kind !== 'project' && (
          <label className="field inline">
            <span>{item.kind === 'task' ? 'Due' : 'Target date'}</span>
            <input type="date" value={item.due ?? ''} onChange={(e) => act(api.updateItem(item.id, { due: e.target.value || null }))} />
          </label>
        )}
        {item.kind === 'thread' && (
          <label className="field inline" title="Worked out from what it has unless you set it: concept, then exploration once it has a chat, notes or files, then execution once a Jira ticket is linked">
            <span>Stage</span>
            <select value={item.lifecycle ?? ''} onChange={(e) => act(api.updateItem(item.id, { lifecycle: (e.target.value || null) as Lifecycle | null }))}>
              <option value="">Worked out ({LIFECYCLES.find((l) => l.stage === autoStage)!.title.toLowerCase()})</option>
              {LIFECYCLES.map((l) => (
                <option key={l.stage} value={l.stage}>
                  {l.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {item.kind === 'initiative' && (
          <label className="field inline" title="Counts toward the day plan’s score for everything under it">
            <span>Importance</span>
            <select value={item.importance ?? ''} onChange={(e) => act(api.updateItem(item.id, { importance: e.target.value ? (Number(e.target.value) as 1 | 2 | 3) : null }))}>
              <option value="">Not set (medium)</option>
              <option value="3">High</option>
              <option value="2">Medium</option>
              <option value="1">Low</option>
            </select>
          </label>
        )}
        {item.kind !== 'project' && !(inspector && pathOf(items, item.id)[0]?.kind === 'project') && (
        <label className="field inline">
          <span>Under</span>
          <select value={item.parentId ?? ''} onChange={(e) => act(api.updateItem(item.id, { parentId: e.target.value || null }))}>
            {(canHold(null, item.kind) || item.parentId === null) && <option value="">{item.kind === 'task' ? '(nothing)' : '(no project)'}</option>}
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.kind})
              </option>
            ))}
          </select>
        </label>
        )}
      </div>
      {item.path && item.kind !== 'project' && !inspector && (
        <div className="field">
          <span>Folder</span>
          <div className="folder-row">
            <code className="small" title="Its folder in the projects folder">
              {item.path}
            </code>
            <button type="button" className="btn small" title="Open its folder in Finder" onClick={() => act(api.revealItem(item.id))}>
              Open folder
            </button>
          </div>
          {item.kind === 'thread' && item.files.length > 0 && (
            <ul className="file-list small">
              {item.files.map((f) => (
                <li key={f}>
                  {onOpenFile ? (
                    <button type="button" className="file-link" onClick={() => onOpenFile(f)}>
                      📄 {f}
                    </button>
                  ) : (
                    <>📄 {f}</>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="field">
        <span>Links</span>
        <LinkChips links={item.links} onRemove={(id) => act(api.removeLink(item.id, id))} />
        <div className="add-row">
          <input
            value={linkText}
            placeholder="Jira key (SNAP-123), Jira link, or web link"
            onChange={(e) => setLinkText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addLink();
              }
            }}
          />
          <button type="button" className="btn small" disabled={!linkText.trim()} onClick={addLink}>
            Link
          </button>
        </div>
      </div>
      {item.kind === 'thread' && inspector && item.files.length > 0 && (
        <div className="field">
          <span>Files</span>
          <ul className="file-list small">
            {item.files.map((f) => (
              <li key={f}>
                <button type="button" className="file-link" onClick={() => onOpenFile?.(f)}>
                  📄 {f}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {item.kind !== 'project' && !(inspector && item.kind === 'initiative') && (
        <label className="check small">
          <input type="checkbox" checked={item.pinned} onChange={(e) => act(api.updateItem(item.id, { pinned: e.target.checked }))} />
          Keep open even when all its Jira tickets are done
        </label>
      )}
      <div className="row-actions wrap detail-actions">
        {item.status === 'open' && (
          <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'agents', focus: `new:item:${item.id}` })}>
            Start session
          </button>
        )}
        {item.status === 'open' && !creating && (
          <button type="button" className="btn small" title="Make a Jira ticket for it and link it" onClick={() => setCreating(true)}>
            Create in Jira
          </button>
        )}
        <button type="button" className="btn small" title="Talk it through with Claude: no branch, nothing changed" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: `item:${item.id}` })}>
          Chat
        </button>
        <button
          type="button"
          className="btn small"
          title="Draft the follow-ups: move and comment on its Jira tickets, reply in its Slack threads, close it"
          onClick={() => act(api.startWrapUp({ itemId: item.id }).then(() => go({ kind: 'tab', tab: 'assistant' })))}
        >
          Wrap up
        </button>
        {item.status === 'open' ? (
          <>
            <button type="button" className="btn small" onClick={() => act(api.updateItem(item.id, { status: 'done' }))}>
              Mark done
            </button>
            <button type="button" className="btn small" onClick={() => act(api.updateItem(item.id, { status: 'dropped' }))}>
              Drop
            </button>
          </>
        ) : (
          <button type="button" className="btn small" onClick={() => act(api.updateItem(item.id, { status: 'open' }))}>
            Reopen
          </button>
        )}
        {kinds.length > 1 && (
          <select className="kind-select" aria-label="Kind" title="What it is" value={item.kind} onChange={(e) => act(api.updateItem(item.id, { kind: e.target.value as ItemKind }))}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k === item.kind ? `A ${k}` : `Make it a${k === 'initiative' ? 'n' : ''} ${k}`}
              </option>
            ))}
          </select>
        )}
        {noDelete ? null : confirmDelete ? (
          <>
            <span className="muted small">
              {item.kind !== 'task' ? 'Delete? Its folder, with everything in it, goes to .trash in the projects folder; its tasks move up.' : hasChildren ? 'Delete? Its items move up a level.' : 'Delete for good?'}
            </span>
            <button type="button" className="btn small danger" onClick={() => act(api.deleteItem(item.id))}>
              Delete
            </button>
            <button type="button" className="btn small" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className="btn small" onClick={() => setConfirmDelete(true)}>
            Delete…
          </button>
        )}
      </div>
      {made && <p className="muted small">Created {made} in Jira and linked it.</p>}
      {creating && (
        <CreateTicket
          item={item}
          onCancel={() => setCreating(false)}
          onDone={(key) => {
            setCreating(false);
            setMade(key);
          }}
        />
      )}
      <details className="history">
        <summary>History</summary>
        <ul>
          {[...item.history].reverse().map((h, i) => (
            <li key={i}>
              <span className="muted">{new Date(h.at).toLocaleString()}</span> · {h.text}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
