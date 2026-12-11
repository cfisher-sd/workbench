import { useState, type ReactNode } from 'react';
import { lifecycleOf, LIFECYCLES, type Item, type Lifecycle, type LinkDraft } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';
import { useNow } from '../useNow.ts';
import { whenLabel } from '../time.ts';
import { CreateTicket } from './CreateTicket.tsx';
import { DescriptionField, linkFromText } from './ItemDetail.tsx';
import { ArtifactList } from './ArtifactList.tsx';
import { LinkChips } from './LinkChips.tsx';

/**
 * A thread in its three stages, each holding what that stage produces: concept its description;
 * exploration its artifacts (web links included) and files, newest first; execution its Jira tickets. The stage it's in starts unfolded.
 */
export function ThreadStages({ item, onError, openFile }: { item: Item; onError: (m: string | null) => void; openFile: (path: string) => void }) {
  const stage = lifecycleOf(item);
  const act = reportTo(onError);
  const remove = (id: string) => act(api.removeLink(item.id, id));
  // Web links from before they were artifacts.
  const urls = item.links.filter((l) => l.type === 'url');
  const now = useNow(60_000);
  const files = [...item.files].sort((a, b) => (item.fileInfo[b]?.at ?? '').localeCompare(item.fileInfo[a]?.at ?? ''));
  const tickets = item.links.filter((l) => l.type === 'jira');
  const [creating, setCreating] = useState(false);
  const open = item.status === 'open';

  return (
    <div className="stages" key={stage}>
      <Stage stage="concept" current={stage} count={item.notes.trim() ? null : 0}>
        <DescriptionField item={item} onError={onError} rows={6} bare />
      </Stage>

      <Stage
        stage="exploration"
        current={stage}
        count={item.artifacts.length + item.files.length + urls.length}
        action={
          item.path && (
            <button type="button" className="node-add stage-action" aria-label={`Open ${item.title}’s folder`} title={`Open its folder in Finder: ${item.path}`} onClick={() => void act(api.revealItem(item.id))}>
              <span className="node-add-icon">📂</span>
            </button>
          )
        }
      >
        <ArtifactList artifacts={item.artifacts} onRemove={(file) => void act(api.removeArtifact(item.id, file))} />
        {files.length > 0 && (
          <ul className="file-list small">
            {files.map((f) => {
              const info = item.fileInfo[f];
              return (
                <li key={f}>
                  <button type="button" className="file-link" title={f} onClick={() => openFile(f)}>
                    <span aria-hidden="true">📄</span>
                    <span className="file-link-text">
                      <span className="file-link-title">{info?.title ?? f}</span>
                      <span className="file-link-meta">
                        {info?.title ? `${f} · ` : ''}
                        {info ? whenLabel(info.at, now) : ''}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <LinkChips links={urls} onRemove={remove} />
        {item.artifacts.length + item.files.length + urls.length === 0 && <p className="muted small">Artifacts, notes and plans: what its chat makes and records here, or links you add.</p>}
        <AddLink item={item} placeholder="Add a link: paste it, a name before it if you like" onError={onError} />
      </Stage>

      <Stage stage="execution" current={stage} count={tickets.length}>
        <LinkChips links={tickets} onRemove={remove} />
        {tickets.length === 0 && <p className="muted small">The Jira tickets that carry the work out.</p>}
        <AddLink item={item} placeholder="Jira key (SNAP-123) or Jira link" onError={onError} jira />
        {open && !creating && (
          <button type="button" className="btn small" title="Make a Jira ticket for it and link it" onClick={() => setCreating(true)}>
            Create in Jira
          </button>
        )}
        {creating && <CreateTicket item={item} onCancel={() => setCreating(false)} onDone={() => setCreating(false)} />}
      </Stage>
    </div>
  );
}

/**
 * One stage, folded to its title and a count unless it's the thread's stage now. `count` null: no count.
 * `action`: a button shown when you point at its header (pressing it doesn't fold the stage).
 */
function Stage({ stage, current, count, action, children }: { stage: Lifecycle; current: Lifecycle; count: number | null; action?: ReactNode; children: ReactNode }) {
  const title = LIFECYCLES.find((l) => l.stage === stage)!.title;
  return (
    <details className={`stage-section stage-${stage}${stage === current ? ' current' : ''}`} open={stage === current}>
      <summary>
        <span className="stage-name">{title}</span>
        {stage === current && <span className="muted small">now</span>}
        {action && (
          <span className="stage-actions" onClick={(e) => e.preventDefault()}>
            {action}
          </span>
        )}
        {count !== null && <span className="count">{count}</span>}
      </summary>
      <div className="stage-body">{children}</div>
    </details>
  );
}

/**
 * A box to link something: Enter adds it. `jira`: only Jira keys and links. Otherwise a web link, with
 * anything typed before it as its name ("Budget sheet https://…"): on a thread it becomes an artifact.
 */
function AddLink({ item, placeholder, onError, jira }: { item: Item; placeholder: string; onError: (m: string | null) => void; jira?: boolean }) {
  const [text, setText] = useState('');
  const add = () => {
    const link = jira ? linkFromText(text) : webLink(text);
    if (!link || (jira && link.type !== 'jira')) {
      onError(jira ? 'Paste a Jira key (SNAP-123) or a Jira link.' : 'Paste a web link (https://…).');
      return;
    }
    void reportTo(onError)(api.addLink(item.id, link)).then(() => setText(''));
  };
  return (
    <input
      className="stage-add"
      value={text}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && text.trim()) {
          e.preventDefault();
          add();
        }
      }}
    />
  );
}

/** "Budget sheet https://…" → that link, named; a bare link → named after its site (by the server). */
function webLink(text: string): LinkDraft | null {
  const m = /(https?:\/\/\S+)/i.exec(text);
  if (!m) return null;
  const label = text.replace(m[1]!, '').trim();
  return label ? { type: 'url', url: m[1]!, label } : { type: 'url', url: m[1]! };
}
