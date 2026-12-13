import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { branchName, defaultChatFolder, worktreePath, type Repo, type Session, type WorktreeInfo } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import type { Settings } from '../../../shared/settings.ts';
import type { WorkItem } from '../../../shared/workItems.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';
import { ChangesPanel, PrChip } from '../components/ChangesPanel.tsx';
// xterm.js is big: loaded only when a session's page opens.
const TerminalPane = lazy(() => import('../components/TerminalPane.tsx').then((m) => ({ default: m.TerminalPane })));

interface Props {
  sessions: Session[];
  settings: Settings;
  items: readonly Item[];
  workItems: readonly WorkItem[];
  /**
   * "new", "new:item:<id>" or "new:work:<id>" opens the new-session form for it, "chat" or "chat:item:<id>"
   * the new-chat form; a session's id opens its page.
   */
  focus?: string;
}

/** A note to show once on the session list, after a session page goes away (Remove kept a branch). */
let flash: string | null = null;

/** Chats live on the Assistant tab, agent sessions on Agents. */
export const homeTab = (s: Pick<Session, 'kind'>) => (s.kind === 'chat' ? 'assistant' : 'agents') as 'assistant' | 'agents';

/** Sessions, each a Claude Code session in its own worktree; and every worktree of your repos. */
export function AgentsView({ sessions, settings, items, workItems, focus }: Props) {
  const repos = settings.agents.repos;
  const [error, setError] = useState<string | null>(() => {
    const f = flash;
    flash = null;
    return f;
  });
  const [view, setView] = useState<'sessions' | 'worktrees'>('sessions');
  const starting = focus?.startsWith('new') ? focus : null;
  const agentSessions = sessions.filter((x) => x.kind === 'agent');
  const now = Date.now();
  const open = focus && !starting ? sessions.find((x) => x.id === focus) : undefined;
  if (open) return <SessionPage s={open} repo={repos.find((r) => r.id === open.repoId)} item={items.find((i) => i.id === open.itemId)} work={workItems.find((w) => w.id === open.workItemId)} />;

  return (
    <section className="page">
      <div className="page-head">
        <h1>Agents</h1>
        {!starting && (
          <div className="row-actions">
            {repos.length > 0 && (
              <button type="button" className="btn primary small" onClick={() => go({ kind: 'tab', tab: 'agents', focus: 'new' })}>
                New session
              </button>
            )}
          </div>
        )}
      </div>
      {repos.length === 0 && (
        <div className="card">
          <p>To start agent sessions, give a project an environment first, in its Setup on the Projects tab. Each session works in one of its checkouts, or in a worktree made from one.</p>
          <button type="button" className="btn primary small" onClick={() => go({ kind: 'tab', tab: 'projects' })}>
            Open Projects
          </button>
        </div>
      )}
      {starting && repos.length > 0 && <NewSession key={starting} focus={starting} repos={repos} items={items} workItems={workItems} />}
      <div className="subtabs" role="tablist">
        {(['sessions', 'worktrees'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} className={`subtab${view === v ? ' current' : ''}`} onClick={() => setView(v)}>
            {v === 'sessions' ? `Sessions (${agentSessions.length})` : 'Worktrees'}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {view === 'sessions' ? <SessionList sessions={agentSessions} repos={repos} items={items} workItems={workItems} now={now} onError={setError} /> : <Worktrees repos={repos} sessions={sessions} onError={setError} />}
    </section>
  );
}

/** A chat: Claude Code in a folder, about an initiative or task or anything, with nothing to merge. */
export function NewChat({ focus, settings, items }: { focus: string; settings: Settings; items: readonly Item[] }) {
  const id = focus.startsWith('item:') ? focus.slice(5) : undefined;
  const item = id ? items.find((i) => i.id === id) : undefined;
  const a = settings.agents;
  const fallback = defaultChatFolder(a);
  const [where, setWhere] = useState<string>('default');
  const [other, setOther] = useState('');
  const [title, setTitle] = useState('');
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = where === 'default' ? '' : where === 'other' ? other.trim() : (a.repos.find((r) => r.id === where)?.path ?? '');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const made = await api.startChat({ title, question, folder: folder || undefined, itemId: item?.id });
      go({ kind: 'tab', tab: 'assistant', focus: made.id });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="card new-session" onSubmit={submit}>
      <h2>New chat{item ? ` about “${item.title}”` : ''}</h2>
      <div className="form-grid">
        <label htmlFor="nc-q">Ask</label>
        <textarea
          id="nc-q"
          rows={4}
          autoFocus
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          }}
          placeholder={item ? 'Optional. Leave it empty and Claude reads up, then says where it stands.' : 'What do you want to talk about? Code, architecture, an artifact (paste its link)…'}
        />
        <label htmlFor="nc-where">Folder</label>
        <div>
          <select id="nc-where" value={where} onChange={(e) => setWhere(e.target.value)}>
            <option value="default">Chat folder{fallback ? ` (${fallback})` : ' (home)'}</option>
            {a.repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} checkout ({r.path})
              </option>
            ))}
            <option value="other">Another folder…</option>
          </select>
          {where === 'other' && <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="/Users/you/somewhere" aria-label="Folder" />}
        </div>
        <label htmlFor="nc-title">Title</label>
        <input id="nc-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={item ? `Chat: ${item.title}` : 'Optional: from the question'} />
      </div>
      <p className="muted small">
        Claude can read what’s in the folder and is told not to change anything unless you ask.{item ? ' It gets the item’s notes, what’s under it, its tickets and links.' : ''} Settings → Agents sets the chat folder and permission mode.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="row-actions">
        <button type="submit" className="btn primary small" disabled={busy || (where === 'other' && !other.trim())}>
          {busy ? 'Starting…' : 'Start chat'}
        </button>
        <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'assistant' })}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function NewSession({ focus, repos, items, workItems }: { focus: string; repos: Repo[]; items: readonly Item[]; workItems: readonly WorkItem[] }) {
  const [, kind, id] = focus.split(':');
  const item = kind === 'item' ? items.find((i) => i.id === id) : undefined;
  const work = kind === 'work' ? workItems.find((w) => w.id === id) : undefined;
  const hosts = repos.filter((r) => r.hostsWorktrees);
  const [repoId, setRepoId] = useState(() => (work ? hosts.find((r) => r.id === 'workbench')?.id : undefined) ?? hosts[0]?.id ?? '');
  const repo = hosts.find((r) => r.id === repoId);
  const firstTicket = item?.links.find((l) => l.type === 'jira');
  const [title, setTitle] = useState(item?.title ?? work?.title ?? '');
  const [ticket, setTicket] = useState(firstTicket?.type === 'jira' ? firstTicket.key : '');
  const [dirs, setDirs] = useState<string[]>(repo?.defaultDirs ?? []);
  const [extra, setExtra] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDirs(repo?.defaultDirs ?? []), [repoId]); // eslint-disable-line react-hooks/exhaustive-deps

  const cleanTicket = /^[A-Za-z][A-Za-z0-9]+-\d+$/.test(ticket.trim()) ? ticket.trim().toUpperCase() : null;
  const branch = repo && title.trim() ? branchName(repo.branchPrefix, cleanTicket, title) : '';
  const allDirs = [...dirs, ...extra.split(/[\s,]+/).filter(Boolean)];
  const knownDirs = repo ? [...new Set([...repo.defaultDirs, ...repo.presets.flatMap((p) => p.dirs)])] : [];

  if (hosts.length === 0) {
    return <div className="card">No checkout has a worktree factory. Add one in a project’s environments (its Setup).</div>;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const made = await api.startSession({ repoId, title, ticket: cleanTicket, dirs: repo?.sparse ? allDirs : undefined, itemId: item?.id, workItemId: work?.id, notes });
      go({ kind: 'tab', tab: 'agents', focus: made.id });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="card new-session" onSubmit={submit}>
      <h2>New session{item ? ` for “${item.title}”` : work ? ` for Workshop: “${work.title}”` : ''}</h2>
      <div className="form-grid">
        <label htmlFor="ns-repo">Repo</label>
        <select id="ns-repo" value={repoId} onChange={(e) => setRepoId(e.target.value)}>
          {hosts.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <label htmlFor="ns-title">Title</label>
        <input id="ns-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What it’s for" />
        <label htmlFor="ns-ticket">Jira ticket</label>
        <input id="ns-ticket" value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="SNAP-123 (optional)" />
        {repo?.sparse && (
          <>
            <span>Folders</span>
            <div>
              <div className="row-actions wrap">
                {repo.presets.map((p) => (
                  <button key={p.name} type="button" className="btn small" onClick={() => setDirs(p.dirs)}>
                    {p.name}
                  </button>
                ))}
              </div>
              <div className="dir-checks">
                {knownDirs.map((d) => (
                  <label key={d} className="check">
                    <input type="checkbox" checked={dirs.includes(d)} onChange={(e) => setDirs(e.target.checked ? [...dirs, d] : dirs.filter((x) => x !== d))} />
                    <code>{d}</code>
                  </label>
                ))}
              </div>
              <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="More folders, separated by spaces" aria-label="More folders" />
            </div>
          </>
        )}
        <label htmlFor="ns-notes">Notes for Claude</label>
        <textarea id="ns-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional. The item’s own notes and tickets go in anyway." />
      </div>
      {repo && branch && (
        <p className="muted small">
          Branch <code>{branch}</code> from <code>origin/{repo.base}</code>, in <code className="path">{worktreePath(repo, branch)}</code>
          {repo.sparse ? ` · sparse: ${allDirs.join(', ') || 'no folders'}` : ' · full worktree'}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row-actions">
        <button type="submit" className="btn primary small" disabled={busy || !title.trim() || (repo?.sparse === true && allDirs.length === 0)}>
          {busy ? 'Starting…' : 'Start session'}
        </button>
        <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'agents' })}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function SessionList({ sessions, repos, items, workItems, now, onError, empty }: { sessions: Session[]; repos: Repo[]; items: readonly Item[]; workItems: readonly WorkItem[]; now: number; onError: (m: string | null) => void; empty?: string }) {
  if (sessions.length === 0) return <p className="muted">{empty ?? 'No sessions yet. Start one here, or with Start session on a task, initiative or Workshop item.'}</p>;
  return (
    <ul className="sessions">
      {[...sessions].reverse().map((s) => (
        <SessionRow key={s.id} s={s} repo={repos.find((r) => r.id === s.repoId)} item={items.find((i) => i.id === s.itemId)} work={workItems.find((w) => w.id === s.workItemId)} now={now} onError={onError} />
      ))}
    </ul>
  );
}

/** What Claude is up to, as a chip. */
export function ActivityChip({ s }: { s: Session }) {
  if (s.status === 'creating') return <span className="pill state-creating">making worktree</span>;
  if (s.status === 'failed') return <span className="pill state-failed">failed</span>;
  if (!s.terminal) return <span className="pill">not running</span>;
  if (s.activity === 'needs-you') return <span className="pill state-failed">needs you</span>;
  if (s.activity === 'idle') return <span className="pill state-ready">finished its turn</span>;
  if (s.activity === null) return <span className="pill">at the prompt</span>;
  return <span className="pill state-creating">working</span>;
}

function SessionRow({ s, repo, item, work, now }: { s: Session; repo?: Repo; item?: Item; work?: WorkItem; now: number; onError: (m: string | null) => void }) {
  return (
    <li className={`card session status-${s.status}`}>
      <div className="session-head">
        <div className="session-title">
          <a href={`#/${homeTab(s)}/${encodeURIComponent(s.id)}`}>
            <strong>{s.title}</strong>
          </a>
          <ActivityChip s={s} />
          <PrChip s={s} />
        </div>
        <button type="button" className="btn primary small" disabled={s.status === 'creating'} onClick={() => go({ kind: 'tab', tab: homeTab(s), focus: s.id })}>
          Open
        </button>
      </div>
      <p className="muted small session-facts">
        {s.kind === 'chat' ? (
          <>
            Chat in <code className="path">{s.worktree}</code>
          </>
        ) : (
          <>
            {repo?.name ?? s.repoId} · <code>{s.branch}</code>
          </>
        )}{' '}
        · {ago(s.createdAt, now)}
        {item && <> · {item.kind === 'task' ? 'Task' : 'Initiative'}</>}
        {work && <> · Workshop item</>}
      </p>
      {s.status === 'creating' && s.note && <p className="muted small">{s.note}…</p>}
      {s.status === 'failed' && s.note && <p className="error small">{s.note}</p>}
      {s.activity === 'needs-you' && s.activityNote && <p className="error small">{s.activityNote}</p>}
    </li>
  );
}

/** One session: Claude's terminal, with what it's doing and the buttons to steer it. */
export function SessionPage({ s, repo, item, work }: { s: Session; repo?: Repo; item?: Item; work?: WorkItem }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [withWorktree, setWithWorktree] = useState(true);
  const [withBranch, setWithBranch] = useState(false);
  const [pane, setPane] = useState<'terminal' | 'changes'>('terminal');
  const act = async (p: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await p();
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <section className="page wide session-page">
      <div className="session-bar">
        <div className="session-title">
          <a href={`#/${homeTab(s)}`} className="muted" aria-label={s.kind === 'chat' ? 'All chats' : 'All sessions'}>
            ←
          </a>
          <h1>{s.title}</h1>
          <ActivityChip s={s} />
          <PrChip s={s} />
        </div>
        <div className="row-actions wrap">
          {s.terminal ? (
            <>
              <button type="button" className="btn small" disabled={busy} title="Interrupt what Claude is doing (Esc). It stays running." onClick={() => act(() => api.interruptClaude(s.id))}>
                Stop
              </button>
              <button type="button" className="btn small" disabled={busy} title="End Claude. The conversation is saved; Resume picks it up." onClick={() => act(() => api.closeClaude(s.id))}>
                Close
              </button>
            </>
          ) : (
            <button type="button" className="btn primary small" disabled={busy || s.status !== 'ready'} onClick={() => act(() => api.startClaude(s.id))}>
              {s.startedAt ? 'Resume' : 'Start Claude'}
            </button>
          )}
          <button type="button" className="btn small" onClick={() => void navigator.clipboard.writeText(s.worktree)} title={s.worktree}>
            Copy path
          </button>
          {!removing && (
            <button type="button" className="btn small" disabled={s.terminal || s.status === 'creating'} title={s.terminal ? 'Close Claude first' : undefined} onClick={() => setRemoving(true)}>
              Remove…
            </button>
          )}
        </div>
      </div>
      <p className="muted small session-facts">
        {s.kind === 'chat' ? (
          <>
            Chat in <code className="path">{s.worktree}</code>
          </>
        ) : (
          <>
            {repo?.name ?? s.repoId} · <code>{s.branch}</code> · <code className="path">{s.worktree}</code>
          </>
        )}
        {s.dirs.length > 0 && <> · sparse: {s.dirs.join(', ')}</>}
        {item && (
          <>
            {' '}
            · <a href={`#/${item.kind === 'task' ? 'tasks' : 'projects'}/${encodeURIComponent(item.id)}`}>{item.title}</a>
          </>
        )}
        {work && (
          <>
            {' '}
            · <a href="#/workshop">Workshop: {work.title}</a>
          </>
        )}
      </p>
      {error && <p className="error">{error}</p>}
      {s.activity === 'needs-you' && <p className="needs-you">{s.activityNote ?? 'Claude needs you'}: answer in the terminal below.</p>}
      {removing && s.kind === 'chat' && (
        <div className="confirm">
          <p className="small">Remove this chat from Workbench? Its folder isn’t touched, and the conversation stays in Claude’s history.</p>
          <div className="row-actions">
            <button type="button" className="btn danger small" disabled={busy} onClick={() => act(() => api.removeSession(s.id, { worktree: false, branch: false }).then(() => go({ kind: 'tab', tab: 'assistant' })))}>
              Remove chat
            </button>
            <button type="button" className="btn small" onClick={() => setRemoving(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {removing && s.kind === 'agent' && (
        <div className="confirm">
          <label className="check">
            <input type="checkbox" checked={withWorktree} onChange={(e) => setWithWorktree(e.target.checked)} /> Remove its worktree (refused if it has uncommitted changes)
          </label>
          <label className="check">
            <input type="checkbox" checked={withBranch} disabled={!withWorktree} onChange={(e) => setWithBranch(e.target.checked)} /> Delete the branch too (only if it’s merged)
          </label>
          <div className="row-actions">
            <button
              type="button"
              className="btn danger small"
              disabled={busy}
              onClick={() =>
                act(() =>
                  api.removeSession(s.id, { worktree: withWorktree, branch: withWorktree && withBranch }).then((r) => {
                    flash = r.note;
                    go({ kind: 'tab', tab: 'agents' });
                  }),
                )
              }
            >
              Remove session
            </button>
            <button type="button" className="btn small" onClick={() => setRemoving(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {s.pr?.state === 'MERGED' && pane === 'terminal' && (
        <p className="merged-note">
          Pull request #{s.pr.number} is merged.{' '}
          <button type="button" className="link-btn inline" onClick={() => setPane('changes')}>
            Finish the session
          </button>{' '}
          to clean up.
        </p>
      )}
      {s.status === 'ready' && s.kind === 'agent' && (
        <div className="subtabs" role="tablist">
          {(['terminal', 'changes'] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={pane === v} className={`subtab${pane === v ? ' current' : ''}`} onClick={() => setPane(v)}>
              {v === 'terminal' ? 'Claude' : 'Changes and pull request'}
            </button>
          ))}
        </div>
      )}
      {s.status === 'ready' && s.kind === 'agent' && pane === 'changes' && (
        <ChangesPanel
          s={s}
          onFinish={(note) => {
            flash = note;
            go({ kind: 'tab', tab: 'agents' });
          }}
        />
      )}
      {s.status === 'creating' && <div className="terminal-idle muted">{s.note ?? 'Making the worktree'}… Claude starts when it’s ready.</div>}
      {s.status === 'failed' && <div className="terminal-idle error">{s.note}</div>}
      {s.status === 'ready' &&
        pane === 'terminal' &&
        (s.terminal ? (
          <Suspense fallback={<div className="terminal-idle muted">Loading the terminal…</div>}>
            <TerminalPane key={s.id} sessionId={s.id} onEnded={() => {}} />
          </Suspense>
        ) : (
          <div className="terminal-idle">
            <p className="muted">{s.activityNote ?? (s.startedAt ? 'Claude isn’t running.' : 'Claude hasn’t started yet.')}</p>
            <button type="button" className="btn primary" disabled={busy} onClick={() => act(() => api.startClaude(s.id))}>
              {s.startedAt ? 'Resume' : 'Start Claude'}
            </button>
          </div>
        ))}
    </section>
  );
}

type Filter = 'all' | 'clean' | 'stale';

function Worktrees({ repos, sessions, onError }: { repos: Repo[]; sessions: Session[]; onError: (m: string | null) => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.worktrees>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const load = async () => {
    setLoading(true);
    try {
      setData(await api.worktrees());
      onError(null);
    } catch (e) {
      onError((e as Error).message);
    }
    setLoading(false);
  };
  useEffect(() => {
    void load();
  }, [sessions.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (p: () => Promise<{ note?: string | null } | unknown>) => {
    try {
      const r = (await p()) as { note?: string | null } | undefined;
      await load();
      if (r?.note) onError(r.note);
    } catch (e) {
      onError((e as Error).message);
    }
  };

  return (
    <div>
      <div className="row-actions wrap worktree-bar">
        {(['all', 'clean', 'stale'] as const).map((f) => (
          <button key={f} type="button" className={`btn small${filter === f ? ' primary' : ''}`} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f === 'clean' ? 'Safe to remove' : 'Stale'}
          </button>
        ))}
        <button type="button" className="btn small" disabled={loading} onClick={() => void load()}>
          {loading ? 'Reading…' : 'Refresh'}
        </button>
      </div>
      <p className="muted small">
        <strong>Safe to remove</strong>: merged (no commits beyond the base, or its remote branch was deleted), no uncommitted changes, and no session. <strong>Stale</strong>: its folder is gone; Prune
        tidies those.
      </p>
      {!data && loading && <p className="muted">Reading worktrees… a big repo takes a few seconds.</p>}
      {data?.map((d) => {
        const repo = repos.find((r) => r.id === d.repoId);
        const list = d.worktrees.filter((w) => filter === 'all' || (filter === 'stale' ? w.prunable : safe(w)));
        const stale = d.worktrees.filter((w) => w.prunable).length;
        return (
          <div key={d.repoId} className="card">
            <div className="inbox-head">
              <h2>
                {repo?.name ?? d.repoId} <span className="count">{d.worktrees.length}</span>
              </h2>
              <span className="row-actions">
                <button type="button" className="btn small" title="git fetch --prune origin: updates merged status" onClick={() => void run(() => api.fetchRepo(d.repoId))}>
                  Fetch
                </button>
                <button type="button" className="btn small" disabled={stale === 0} onClick={() => void run(() => api.pruneRepo(d.repoId))}>
                  Prune{stale > 0 ? ` (${stale})` : ''}
                </button>
              </span>
            </div>
            {d.error && <p className="error">{d.error}</p>}
            {list.length === 0 && !d.error && <p className="muted small">None.</p>}
            <ul className="worktrees">
              {list.map((w) => (
                <WorktreeRow key={w.path} w={w} session={sessions.find((s) => s.id === w.sessionId)} onRemove={(b) => run(() => api.removeWorktree(d.repoId, w.path, b))} />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

const safe = (w: WorktreeInfo) => !w.main && !w.prunable && !w.locked && w.changes === 0 && w.merged !== null && !w.sessionId;

function WorktreeRow({ w, session, onRemove }: { w: WorktreeInfo; session?: Session; onRemove: (deleteBranch: boolean) => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const name = useMemo(() => w.path.split('/').pop(), [w.path]);
  return (
    <li className="worktree">
      <div className="worktree-line">
        <div className="worktree-main">
          <strong>{name}</strong> {w.main && <span className="pill">checkout</span>}
          {w.branch ? <code>{w.branch}</code> : <span className="muted small">detached at {w.head.slice(0, 9)}</span>}
          {w.prunable && <span className="pill overdue">folder gone</span>}
          {w.locked && <span className="pill">locked</span>}
          {w.changes !== null && w.changes > 0 && <span className="pill overdue">{w.changes} uncommitted</span>}
          {w.ahead !== null && w.ahead > 0 && <span className="pill">{w.ahead} ahead</span>}
          {w.behind !== null && w.behind > 0 && <span className="pill">{w.behind} behind</span>}
          {w.merged === 'remote-gone' && <span className="pill on-now">remote branch deleted</span>}
          {w.merged === 'in-base' && <span className="pill on-now">nothing beyond base</span>}
          {w.sparse && <span className="pill">sparse</span>}
          {session && (
            <a className="pill" href="#/agents">
              session: {session.title}
            </a>
          )}
        </div>
        {!w.main && !session && !confirming && (
          <button type="button" className="btn small" onClick={() => setConfirming(true)}>
            Remove…
          </button>
        )}
      </div>
      <div className="muted small">
        <code className="path">{w.path}</code>
      </div>
      {confirming && (
        <div className="confirm">
          <span className="small">
            Remove this worktree?{' '}
            {w.changes ? 'It has uncommitted changes, so git will refuse.' : w.merged ? 'It’s merged and clean.' : 'Its branch has commits that aren’t merged; the branch stays.'}
          </span>
          {w.branch && w.merged && (
            <label className="check">
              <input type="checkbox" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} /> Delete <code>{w.branch}</code> too
            </label>
          )}
          <div className="row-actions">
            <button type="button" className="btn danger small" onClick={() => void onRemove(deleteBranch && w.merged !== null).then(() => setConfirming(false))}>
              Remove
            </button>
            <button type="button" className="btn small" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
