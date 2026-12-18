import { useState, type ReactNode } from 'react';
import { ownTickets, stageOf, STAGE_TITLES, workItemsOf, type Item, type ItemStage, type LinkDraft } from '../../../shared/items.ts';
import type { Repo, Session } from '../../../shared/agents.ts';
import { WorkList } from './WorkList.tsx';
import { folderChildren } from '../../../shared/projects.ts';
import { showItem } from '../route.ts';
import { AddChild } from './AddChild.tsx';
import { ItemIcon } from './ItemIcon.tsx';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';
import { CreateTicket } from './CreateTicket.tsx';
import { linkFromText } from './ItemDetail.tsx';
import { ConceptSections } from './ConceptSections.tsx';
import { LinkDialog } from './ItemDialogs.tsx';
import { ArtifactList } from './ArtifactList.tsx';
import { FileRows } from './FileRows.tsx';
import { LinkChips } from './LinkChips.tsx';
import { DefineWork } from './DefineWork.tsx';

/**
 * A thread or initiative in its stages, each holding what that stage produces: concept its description,
 * then an initiative's children (unfolded); Documentation (the exploration stage) its artifacts (web links
 * included) and files, newest first, always there; work its Jira tickets (work items, each with its own agent): one alone shown whole, as its own inspector shows it, with a button to add another; two or more as cards in buckets.
 * While an open one has no work items, Work is a single Define the work (see DefineWork). The stage it's in starts unfolded; an initiative with
 * nothing of its own yet is a Parent, shown on its children.
 */
export function ThreadStages({ item, items, sessions, repos = [], onError, openFile }: { item: Item; items: readonly Item[]; sessions: readonly Session[]; repos?: readonly Repo[]; onError: (m: string | null) => void; openFile: (path: string) => void }) {
  const stage = stageOf(item);
  const kids = folderChildren(items, item.id);
  const act = reportTo(onError);
  const remove = (id: string) => act(api.removeLink(item.id, id));
  // Web links from before they were artifacts.
  const urls = item.links.filter((l) => l.type === 'url');
  const work = workItemsOf(items, item.id);
  const [creating, setCreating] = useState(false);
  // A project that tracks its own work: work items are its own, named here, not Jira tickets.
  const own = ownTickets(items, item);
  const [addingWork, setAddingWork] = useState(false);
  // A lone work item fills Work; its Add another work item shows how to add one (a Jira project's choices).
  const solo = work.length === 1;
  const [choosing, setChoosing] = useState(false);
  const [workTitle, setWorkTitle] = useState('');
  const addWork = () => {
    const title = workTitle.trim();
    if (!title) return;
    // In a Jira project it's a draft, a work item before its ticket.
    void act(api.addItem({ kind: 'task', title, parentId: item.id, workItem: true }).then(() => setWorkTitle('')));
  };
  // The Concept header's +: name a new section.
  const [addingSection, setAddingSection] = useState(false);
  // Documentation's or Work's +: a dialog for a web link or a Jira ticket.
  const [addingLink, setAddingLink] = useState<'web' | 'jira' | null>(null);
  const open = item.status === 'open';
  // How far it's opened: Work shows once it's in execution (its first work item opens it).
  const working = stage === 'execution';
  return (
    <div className="stages" key={stage}>
      <Stage
        stage="concept"
        current={stage}
        count={item.notes.trim() ? null : 0}
        open={stage === 'parent'}
        action={
          <HeaderAdd label="Add a section" onClick={() => setAddingSection(true)} />
        }
      >
        <ConceptSections item={item} onError={onError} adding={addingSection} doneAdding={() => setAddingSection(false)} />
      </Stage>

      {kids.length > 0 && (
        <Stage stage="parent" title="Children" current={stage} count={kids.length} open>
          <ul className="inspect-list">
            {kids.map((k) => {
              const s = k.kind === 'task' ? null : stageOf(k);
              return (
                <li key={k.id}>
                  <button type="button" className={`inspect-child${k.status !== 'open' ? ' is-done' : ''}`} onClick={() => showItem(k.id)}>
                    <ItemIcon item={k} />
                    <span className="node-title">{k.title}</span>
                    {s && <span className={`node-stage stage-${s}`}>{STAGE_TITLES[s]}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {item.status === 'open' && (
            <div className="stage-add">
              <AddChild parent={item} onError={onError} />
            </div>
          )}
        </Stage>
      )}

      <Stage
        stage="exploration"
        current={stage}
        count={item.artifacts.length + item.files.length + urls.length}
        action={
          <>
            <HeaderAdd label="Add a link" onClick={() => setAddingLink('web')} />
            {item.path && (
              <button type="button" className="node-add stage-action" aria-label={`Open ${item.title}’s folder`} title={`Open its folder in Finder: ${item.path}`} onClick={() => void act(api.revealItem(item.id))}>
                <span className="node-add-icon">📂</span>
              </button>
            )}
          </>
        }
      >
        <ArtifactList artifacts={item.artifacts} onRemove={(file) => void act(api.removeArtifact(item.id, file))} />
        <FileRows item={item} openFile={openFile} />
        <LinkChips links={urls} onRemove={remove} />
        {item.artifacts.length + item.files.length + urls.length === 0 && <p className="muted small">Artifacts, notes and plans: what its chat makes and records here, or links you add with + on this header.</p>}
      </Stage>

      {/* No work items yet: one press defines the work (and its ticket, in a Jira project). */}
      {open && work.length === 0 && <DefineWork key={item.id} item={item} own={own} onError={onError} />}

      {working && !(open && work.length === 0) && (
        <Stage stage="execution" current={stage} count={work.length === 1 ? null : work.length} action={<HeaderAdd label={own ? 'Add a work item' : 'Add a Jira ticket'} onClick={() => (own ? setAddingWork(true) : setAddingLink('jira'))} />}>
          <WorkList item={item} items={items} sessions={sessions} repos={repos} onError={onError} addAnother={open && !addingWork && !creating && !(choosing && !own) ? () => (own ? setAddingWork(true) : setChoosing(true)) : undefined} />
          {work.length === 0 && <p className="muted small">{own ? 'The work items that carry it out, each with its own agent: + on this header adds one.' : 'The Jira tickets that carry it out, each with its own agent: + on this header adds one.'}</p>}
          {addingWork && open && (
            <form
              className="work-add"
              onSubmit={(e) => {
                e.preventDefault();
                addWork();
              }}
            >
              <input autoFocus value={workTitle} placeholder={own ? 'A work item: what to do' : 'A draft work item: what to do (its ticket comes later)'} aria-label="New work item" onChange={(e) => setWorkTitle(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAddingWork(false)} />
              <button type="submit" className="btn small" disabled={!workTitle.trim()}>
                Add
              </button>
            </form>
          )}
          {!own && open && !creating && (!solo || choosing) && (
            <div className="row-actions">
              <button type="button" className="btn small" title="Make a Jira ticket for it and link it" onClick={() => setCreating(true)}>
                Create ticket
              </button>
              {!addingWork && (
                <button type="button" className="btn small" title="Write a work item now and create its ticket later (its chat can draft them too)" onClick={() => setAddingWork(true)}>
                  Draft a work item
                </button>
              )}
              {solo && (
                <button type="button" className="btn small" title="Link a ticket that's already in Jira" onClick={() => setAddingLink('jira')}>
                  Add a Jira ticket
                </button>
              )}
            </div>
          )}
          {creating && <CreateTicket item={item} onCancel={() => setCreating(false)} onDone={() => setCreating(false)} />}
        </Stage>
      )}

      {addingLink && (
        <LinkDialog
          title={addingLink === 'jira' ? 'Add a Jira ticket' : 'Add a link'}
          jira={addingLink === 'jira'}
          close={() => setAddingLink(null)}
          save={(url, name) => {
            const link = addingLink === 'jira' ? linkFromText(url) : webLink(name ? `${name} ${url}` : url);
            if (!link || (addingLink === 'jira' && link.type !== 'jira')) return Promise.reject(new Error(addingLink === 'jira' ? 'That isn’t a Jira key (SNAP-123) or a Jira link.' : 'That isn’t a web link (https://…).'));
            return api.addLink(item.id, link);
          }}
        />
      )}
    </div>
  );
}

/**
 * One stage, folded to its title and a count unless it's the thread's stage now. `count` null: no count.
 * `action`: a button shown when you point at its header (pressing it doesn't fold the stage).
 */
function Stage({ stage, title = STAGE_TITLES[stage], current, count, action, open, children }: { stage: ItemStage; title?: string; current: ItemStage; count: number | null; action?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className={`stage-section stage-${stage}${stage === current ? ' current' : ''}`} open={open || stage === current}>
      <summary>
        <span className="stage-name">{title}</span>
        {stage === current && <span className="muted small">{stage === 'parent' ? 'a parent: nothing of its own yet' : 'now'}</span>}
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

/** A + on a stage's header, shown when you point at it; it unfolds the stage too, to show what's added. */
function HeaderAdd({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="node-add stage-action"
      aria-label={label}
      title={label}
      onClick={(e) => {
        const details = e.currentTarget.closest('details');
        if (details) details.open = true;
        onClick();
      }}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** "Budget sheet https://…" → that link, named; a bare link → named after its site (by the server). */
export function webLink(text: string): LinkDraft | null {
  const m = /(https?:\/\/\S+)/i.exec(text);
  if (!m) return null;
  const label = text.replace(m[1]!, '').trim();
  return label ? { type: 'url', url: m[1]!, label } : { type: 'url', url: m[1]! };
}
