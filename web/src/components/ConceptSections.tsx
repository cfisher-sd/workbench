import { useEffect, useRef, useState } from 'react';
import type { Item } from '../../../shared/items.ts';
import { cleanSectionTitle, joinSections, splitSections, type Section } from '../../../shared/sections.ts';
import { api } from '../api.ts';
import { reportTo } from '../useAction.ts';
import { ConfirmDialog, NameDialog } from './ItemDialogs.tsx';

/**
 * A thread's or initiative's concept: its description as a list of sections (see shared/sections.ts).
 * The first has no name and can't be removed; each other one has a header that folds and unfolds it when
 * pressed (remembered per item), and that, when you point at it, shows ✎ to rename it in place and a bin
 * to remove it (after asking). Text is saved when you leave a box.
 * `adding`: the Concept header's + was pressed, so ask for a new section's name.
 */
export function ConceptSections({ item, onError, adding, doneAdding }: { item: Item; onError: (m: string | null) => void; adding: boolean; doneAdding: () => void }) {
  const [sections, setSections] = useState<Section[]>(() => splitSections(item.notes));
  const [editing, setEditing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [fresh, setFresh] = useState<number | null>(null);
  const focused = useRef(false);
  // Sections you've folded, by name, kept per item across visits.
  const foldKey = `workbench.foldedSections.${item.id}`;
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(foldKey) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const keepFolded = (next: Set<string>) => {
    setFolded(next);
    if (next.size) localStorage.setItem(foldKey, JSON.stringify([...next]));
    else localStorage.removeItem(foldKey);
  };
  const flip = (title: string) => {
    const next = new Set(folded);
    if (!next.delete(title)) next.add(title);
    keepFolded(next);
  };

  // The file changed underneath (a chat, an edit by hand): take it, unless you're typing.
  useEffect(() => {
    if (!focused.current && editing === null && joinSections(sections) !== item.notes) setSections(splitSections(item.notes));
  }, [item.notes]);

  const save = (next: Section[]) => {
    setSections(next);
    const notes = joinSections(next);
    return notes === item.notes ? Promise.resolve() : api.updateItem(item.id, { notes });
  };
  const report = reportTo(onError);
  const setBody = (i: number, body: string) => setSections(sections.map((s, j) => (j === i ? { ...s, body } : s)));

  return (
    <div className="concept-sections">
      {sections.map((s, i) => (
        <div key={i} className="concept-section">
          {i > 0 &&
            (editing === i ? (
              <SectionTitleInput
                title={s.title ?? ''}
                done={(title) => {
                  setEditing(null);
                  const t = title === null ? '' : cleanSectionTitle(title);
                  if (t && t !== s.title) {
                    // A folded section stays folded under its new name.
                    if (folded.has(s.title!)) keepFolded(new Set([...folded].map((f) => (f === s.title ? t : f))));
                    void report(save(sections.map((x, j) => (j === i ? { ...x, title: t } : x))));
                  }
                }}
              />
            ) : (
              <div
                className="concept-head"
                role="button"
                tabIndex={0}
                aria-expanded={!folded.has(s.title!)}
                title={folded.has(s.title!) ? 'Unfold' : 'Fold'}
                onClick={() => flip(s.title!)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    flip(s.title!);
                  }
                }}
              >
                <span className={`chevron${folded.has(s.title!) ? '' : ' open'}`} aria-hidden="true" />
                <h4>{s.title}</h4>
                <span className="concept-actions" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="sec-btn" aria-label={`Rename ${s.title}`} title="Rename" onClick={() => setEditing(i)}>
                    <PencilIcon />
                  </button>
                  <button type="button" className="sec-btn danger" aria-label={`Delete ${s.title}`} title="Delete" onClick={() => setRemoving(i)}>
                    <TrashIcon />
                  </button>
                </span>
              </div>
            ))}
          {!(i > 0 && folded.has(s.title!) && editing !== i) && (
            <textarea
              aria-label={s.title ?? 'Description'}
              className="grow"
              rows={i === 0 ? 6 : 3}
              value={s.body}
              autoFocus={fresh === i}
              placeholder={i === 0 ? 'What it is, and why' : 'Write here'}
              onFocus={() => (focused.current = true)}
              onChange={(e) => setBody(i, e.target.value)}
              onBlur={() => {
                focused.current = false;
                void report(save(sections));
              }}
            />
          )}
        </div>
      ))}

      {adding && (
        <NameDialog
          title="New section"
          placeholder="e.g. Goals"
          hint="A heading in its description, with its own text under it."
          close={doneAdding}
          save={async (name) => {
            const next = [...sections, { title: cleanSectionTitle(name) || 'Untitled', body: '' }];
            setFresh(next.length - 1);
            await save(next);
          }}
        />
      )}
      {removing !== null && sections[removing] && (
        <ConfirmDialog
          title={`Delete “${sections[removing].title}”?`}
          close={() => setRemoving(null)}
          confirm={() => {
            const title = sections[removing]!.title!;
            if (folded.has(title)) keepFolded(new Set([...folded].filter((f) => f !== title)));
            return save(sections.filter((_, j) => j !== removing));
          }}
        >
          <p className="muted small">The section and its text go from the description.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/** A section's name being edited: Enter or leaving it keeps it, Escape doesn't. */
function SectionTitleInput({ title, done }: { title: string; done: (title: string | null) => void }) {
  const [text, setText] = useState(title);
  const finished = useRef(false);
  const finish = (t: string | null) => {
    if (finished.current) return;
    finished.current = true;
    done(t);
  };
  return (
    <input
      className="concept-title-input"
      aria-label="Section name"
      autoFocus
      value={text}
      maxLength={200}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(text);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={() => finish(text)}
    />
  );
}

function PencilIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16" />
      <path d="M10 11v6M14 11v6" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M9 7V4h6v3" />
    </svg>
  );
}
