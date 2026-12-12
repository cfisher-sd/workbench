import { TicketType } from "./TicketType.tsx";
import { useMemo, useState } from "react";
import type { Item } from "../../../shared/items.ts";
import type { JiraState, JiraTicket } from "../../../shared/jira.ts";
import {
  suggestPlacements,
  type Suggestion,
} from "../../../shared/jiraSort.ts";
import { api } from "../api.ts";
import { TodayButton } from "../today.tsx";

const FOLD_KEY = "workbench.jiraInbox.folded";

/**
 * New tickets assigned to you that no item covers. Each one: make it a task or initiative, add it to an
 * item, or dismiss it. Auto-sort suggests a home for each from Jira's hierarchy; you accept them.
 */
export function JiraInbox({
  jira,
  items,
  onError,
}: {
  jira: JiraState;
  items: readonly Item[];
  onError: (m: string | null) => void;
}) {
  const [sorting, setSorting] = useState(false);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // Folded or open is remembered in this browser.
  const [folded, setFolded] = useState(
    () => localStorage.getItem(FOLD_KEY) === "1",
  );
  const toggle = () => {
    localStorage.setItem(FOLD_KEY, folded ? "0" : "1");
    setFolded(!folded);
  };
  const suggestions = useMemo(() => {
    if (!sorting) return new Map<string, Suggestion>();
    return new Map(
      suggestPlacements(jira.inbox, jira.tickets, items)
        .filter((s) => !skipped.has(s.key))
        .map((s) => [s.key, s]),
    );
  }, [sorting, skipped, jira.inbox, jira.tickets, items]);

  if (jira.inbox.length === 0) return null;

  const accept = async (keys: string[]) => {
    setBusy(true);
    try {
      const r = await api.sortTickets(keys);
      onError(r.errors.length > 0 ? r.errors.join(" ") : null);
    } catch (e) {
      onError((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <div className="card jira-inbox">
      <div className="inbox-head">
        <h2 className="list-head">
          <button
            type="button"
            className="fold"
            aria-expanded={!folded}
            onClick={toggle}
          >
            <span className="fold-arrow" aria-hidden="true">
              <span className={`chevron${folded ? '' : ' open'}`} />
            </span>
            New from Jira <span className="count">{jira.inbox.length}</span>
          </button>
        </h2>
        {!folded && (
          <span className="row-actions">
            {sorting ? (
              <>
                <button
                  type="button"
                  className="btn small primary"
                  disabled={busy || suggestions.size === 0}
                  onClick={() => void accept([...suggestions.keys()])}
                >
                  Accept all ({suggestions.size})
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setSorting(false);
                    setSkipped(new Set());
                  }}
                >
                  Done sorting
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn small"
                title="Suggest a home for each ticket from Jira’s hierarchy"
                onClick={() => setSorting(true)}
              >
                Auto-sort
              </button>
            )}
          </span>
        )}
      </div>
      {!folded && (
        <>
          <p className="muted small">
            {sorting
              ? "Suggested from each ticket’s parents in Jira and what you’ve already linked. Accept, or skip to file it yourself."
              : "Assigned to you, and not on any task or initiative yet. Its title follows Jira until you rename it."}
          </p>
          <ul className="inbox-list">
            {jira.inbox.map((key) => {
              const t = jira.tickets[key];
              if (!t) return null;
              const s = suggestions.get(key);
              return (
                <InboxRow key={key} ticket={t} items={items} onError={onError}>
                  {s && (
                    <div className="suggestion">
                      <div>
                        <span className="suggestion-label">→ {s.label}</span>
                        <span className="muted small"> · {s.reason}</span>
                      </div>
                      <span className="row-actions">
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={busy}
                          onClick={() => void accept([key])}
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          className="btn small"
                          disabled={busy}
                          onClick={() => setSkipped(new Set([...skipped, key]))}
                        >
                          Skip
                        </button>
                      </span>
                    </div>
                  )}
                </InboxRow>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function InboxRow({
  ticket,
  items,
  onError,
  children,
}: {
  ticket: JiraTicket;
  items: readonly Item[];
  onError: (m: string | null) => void;
  children?: React.ReactNode;
}) {
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const initiatives = items.filter(
    (i) => i.kind === "initiative" && i.status === "open",
  );
  const openItems = items.filter((i) => i.status === "open");
  const parent = ticket.parent;
  const run = async (p: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await p();
      onError(null);
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  };
  // `target` is "" (a task on its own), "under:<initiative id>" or "join:<item id>".
  const addTask = () => {
    if (target.startsWith("join:"))
      return run(() =>
        api.ingestTicket(ticket.key, { itemId: target.slice(5) }),
      );
    return run(() =>
      api.ingestTicket(ticket.key, {
        kind: "task",
        parentId: target.startsWith("under:") ? target.slice(6) : null,
      }),
    );
  };
  return (
    <li className="inbox-row">
      <div className="inbox-ticket">
        <a
          className={`chip chip-jira cat-${ticket.category}`}
          href={ticket.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          {ticket.key}
        </a>
        <span className="inbox-summary">{ticket.summary}</span>
        <span className="muted small">
          <TicketType type={ticket.issueType} /> {ticket.status}
          {parent ? ` · in ${parent}` : ""}
        </span>
      </div>
      {children ?? (
        <div className="row-actions wrap">
          <TodayButton refId={`jira:${ticket.key}`} />
          <select
            aria-label={`Where ${ticket.key} goes`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            disabled={busy}
          >
            <option value="">New task</option>
            {initiatives.length > 0 && (
              <optgroup label="New task under">
                {initiatives.map((i) => (
                  <option key={i.id} value={`under:${i.id}`}>
                    {i.title}
                  </option>
                ))}
              </optgroup>
            )}
            {openItems.length > 0 && (
              <optgroup label="Add to an existing item">
                {openItems.map((i) => (
                  <option key={i.id} value={`join:${i.id}`}>
                    {i.kind === "initiative" ? "◆ " : ""}
                    {i.title}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button
            type="button"
            className="btn small primary"
            disabled={busy}
            onClick={addTask}
          >
            Add
          </button>
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() =>
              run(() => api.ingestTicket(ticket.key, { kind: "initiative" }))
            }
          >
            As project
          </button>
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() => run(() => api.dismissTicket(ticket.key))}
          >
            Dismiss
          </button>
        </div>
      )}
    </li>
  );
}
