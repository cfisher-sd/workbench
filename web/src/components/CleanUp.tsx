import { useEffect, useState } from 'react';
import type { Repo } from '../../../shared/agents.ts';
import type { CleanupAudit, CleanupEntry } from '../../../shared/cleanup.ts';
import { api } from '../api.ts';

type Result = { key: string; title: string; ok: boolean; note: string | null };

const ACTION: Record<CleanupEntry['action'], string> = {
  finish: 'Finish',
  forget: 'Forget',
  'remove-worktree': 'Remove',
  prune: 'Prune',
};

/**
 * Clean out old environments: the agents and worktrees that look dead (PR merged or closed, ticket or
 * work item done, folder gone, untouched for weeks), the sure ones ticked, then cleaned in one go.
 */
export function CleanUp({ repos: given, onClose }: { repos?: Repo[]; onClose: () => void }) {
  const [repos, setRepos] = useState<Repo[]>(given ?? []);
  const [audit, setAudit] = useState<CleanupAudit | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);

  const show = (a: CleanupAudit) => {
    setAudit(a);
    setTicked(new Set(a.entries.filter((e) => e.suggested && !e.blocked).map((e) => e.key)));
  };
  const load = async () => {
    setBusy(true);
    try {
      show(await api.cleanup());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  useEffect(() => {
    void load();
    if (!given) api.settings().then((st) => setRepos(st.agents.repos), () => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const clean = async () => {
    setBusy(true);
    try {
      const r = await api.cleanOut([...ticked]);
      setResults(r.results);
      show(r.audit);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const toggle = (key: string, on: boolean) =>
    setTicked((t) => {
      const next = new Set(t);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const name = (id: string) => repos.find((r) => r.id === id)?.name ?? id;
  const groups = audit ? [...new Set(audit.entries.map((e) => e.repoId))] : [];

  return (
    <div className="card cleanup">
      <div className="inbox-head">
        <h2>Clean up</h2>
        <span className="row-actions">
          <button type="button" className="btn small" disabled={busy} onClick={() => void load()}>
            {busy && !audit ? 'Reading…' : 'Look again'}
          </button>
          <button type="button" className="btn small" onClick={onClose}>
            Close
          </button>
        </span>
      </div>
      <p className="muted small">
        Agents and worktrees that look dead. The sure ones (PR merged, ticket or work item done, branch merged, folder gone) are ticked; closed PRs, tickets in QA and ones untouched for two weeks are
        listed for you to decide. Nothing with uncommitted changes, or whose Claude is working, is touched, and a branch is only deleted once it’s merged. Run <strong>Fetch</strong> on the Worktrees tab
        first to see branches merged on GitHub.
      </p>
      {error && <p className="error">{error}</p>}
      {results && results.length > 0 && (
        <ul className="cleanup-results small">
          {results.map((r) => (
            <li key={r.key} className={r.ok ? '' : 'error'}>
              {r.ok ? 'Cleaned' : 'Not cleaned'}: {r.title}
              {r.note ? ` (${r.note})` : ''}
            </li>
          ))}
        </ul>
      )}
      {!audit && busy && <p className="muted">Reading agents and worktrees… a big repo takes a few seconds.</p>}
      {audit?.errors.map((e) => (
        <p key={e.repoId} className="error small">
          Couldn’t read {name(e.repoId)}’s worktrees, so none of them is judged: {e.error}
        </p>
      ))}
      {audit && audit.entries.length === 0 && <p className="muted">Nothing to clean out.</p>}
      {groups.map((repoId) => (
        <div key={repoId}>
          <h3 className="small">{name(repoId)}</h3>
          <ul className="worktrees">
            {audit!.entries
              .filter((e) => e.repoId === repoId)
              .map((e) => (
                <li key={e.key} className="worktree">
                  <label className="check">
                    <input type="checkbox" disabled={busy || e.blocked !== null} checked={ticked.has(e.key)} onChange={(ev) => toggle(e.key, ev.target.checked)} />
                    <span>
                      <strong>{e.title}</strong> <span className="pill">{ACTION[e.action]}</span>
                      {e.blocked && <span className="pill overdue">{e.blocked}</span>}
                    </span>
                  </label>
                  <div className="muted small">
                    {e.why[0]!.toUpperCase() + e.why.slice(1)}. {e.does}
                    {e.branch && (
                      <>
                        {' '}
                        <code>{e.branch}</code>
                      </>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </div>
      ))}
      {audit && audit.entries.length > 0 && (
        <div className="row-actions">
          <button type="button" className="btn danger small" disabled={busy || ticked.size === 0} onClick={() => void clean()}>
            {busy && audit ? 'Cleaning…' : `Clean out ${ticked.size}`}
          </button>
        </div>
      )}
    </div>
  );
}
