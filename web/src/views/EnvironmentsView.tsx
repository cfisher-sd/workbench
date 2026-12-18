import { LingeringPanel } from '../components/Lingering.tsx';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { EnvironmentInfo, ServerProcess, ServerRun, TestRun } from '../../../shared/environments.ts';
import { agentLine, serverLine, switchHeadline, type BranchSwitch } from '../../../shared/branchSwitch.ts';
import { api } from '../api.ts';
import { ConfirmDialog, Dialog } from '../components/ItemDialogs.tsx';
import type { EnvCleanupCheck } from '../../../shared/envCleanup.ts';
import { CleanUp } from '../components/CleanUp.tsx';

const TerminalPane = lazy(() => import('../components/TerminalPane.tsx').then((m) => ({ default: m.TerminalPane })));

/**
 * Environments: your checkouts (cube, cube2) as places to run things. Each card says what it's on and
 * whether Unity and the server are running (and who started the server), runs the server from Rider's
 * run configurations, stops it whoever started it, and opens it in Rider or Unity. What's running
 * outside Workbench is looked for every few seconds while the tab is open.
 */
export function EnvironmentsView() {
  const { envs, error, act } = useEnvironments();
  const [cleaning, setCleaning] = useState(false);

  return (
    <section className="page environments-page">
      <div className="page-head">
        <h1>Environments</h1>
        <div className="row-actions">
          <button type="button" className="btn small" title="Find dead agents and worktrees (PR merged, ticket done, folder gone) and clean them out" onClick={() => setCleaning(true)}>
            Clean out old environments…
          </button>
        </div>
      </div>
      <p className="muted lead">Your projects’ checkouts, as places to run things, a server and Unity or a web app. Each project sets its own in its Setup.</p>
      {cleaning && <CleanUp onClose={() => setCleaning(false)} />}
      {error && <p className="error">{error}</p>}
      {envs === null ? (
        <p className="muted">Looking…</p>
      ) : envs.length === 0 ? (
        <p className="muted">No environments yet. Add them to a project in its Setup, on the Projects tab.</p>
      ) : (
        <>
          <div className="env-cards">
            {envs
              .filter((e) => !e.worktree)
              .map((e) => (
                <EnvCard key={e.id} env={e} all={envs} act={act} />
              ))}
          </div>
          {envs.some((e) => e.worktree) && (
            <>
              <h2 className="env-group">Agents’ worktrees</h2>
              <p className="muted small">Each agent working in a worktree, as a place of its own to run its server or tests. They go when its work is done.</p>
              <div className="env-cards worktrees">
                {envs
                  .filter((e) => e.worktree)
                  .map((e) => (
                    <EnvCard key={e.id} env={e} all={envs} act={act} />
                  ))}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The environments, looked at again every few seconds while shown (and `on`); `act` runs an action, then
 * looks again.
 */
export function useEnvironments(on = true) {
  const [envs, setEnvs] = useState<EnvironmentInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => api.environments().then(setEnvs, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    if (!on) return;
    void refresh();
    const t = setInterval(() => void refresh(), 3000);
    return () => clearInterval(t);
  }, [refresh, on]);
  const act = async (p: Promise<unknown>) => {
    setError(null);
    try {
      await p;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    await refresh();
  };
  return { envs, error, act, refresh };
}

const BY: Record<ServerProcess['by'], string> = { workbench: 'started here', rider: 'started in Rider', other: 'started outside Workbench' };

function since(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Whether the environment has a branch checked out: by name, or detached at its tip. */
export function hasBranch(env: Pick<EnvironmentInfo, 'branch' | 'heads'>, branch: string): boolean {
  return env.branch === branch || (env.heads ?? []).includes(branch);
}

/**
 * One environment. `compact` (in a ticket's inspector): no path or run history, and a running server's
 * output starts folded. `branch`: a branch to point out when it's the one checked out. `close`: a × that
 * puts it away.
 */
export function EnvCard({ env, all, act, compact = false, branch, close }: { env: EnvironmentInfo; all: EnvironmentInfo[]; act: (p: Promise<unknown>) => Promise<void>; compact?: boolean; branch?: string; close?: () => void }) {
  const [config, setConfig] = useState(() => localStorage.getItem(`workbench.envConfig.${env.id}`) ?? '');
  const chosen = env.configs.includes(config) ? config : (env.configs[0] ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [swap, setSwap] = useState<EnvironmentInfo | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const live = env.runs.find((r) => r.live) ?? null;
  const [showLog, setShowLog] = useState(!compact);
  const [logOf, setLogOf] = useState<string | null>(null);
  const shownRun = env.runs.find((r) => r.id === (logOf ?? live?.id)) ?? null;
  const running = env.server !== null || live !== null;
  const elsewhere = all.find((o) => o.id !== env.id && (o.server !== null || o.runs.some((r) => r.live))) ?? null;

  const doing = async (what: string, p: () => Promise<unknown>) => {
    setBusy(what);
    await act(p());
    setBusy(null);
  };
  const run = () => {
    localStorage.setItem(`workbench.envConfig.${env.id}`, chosen);
    if (elsewhere) return setSwap(elsewhere);
    setLogOf(null);
    setShowLog(true);
    void doing('run', () => api.runServer(env.id, chosen));
  };

  return (
    <article className={`env-card${running ? ' is-running' : ''}${compact ? ' compact' : ''}`}>
      <header className="env-head">
        <h2>{env.name}</h2>
        {env.worktree && <span className="muted small">a worktree of {env.worktree.of}</span>}
        {!compact && <code className="path small">{env.path}</code>}
      </header>
      <p className="env-line">
        {env.branch ? (
          <>
            {env.detached ? 'At ' : 'On '}
            <code>{env.branch}</code>
            {env.detached && <span className="muted"> (detached{env.heads?.length ? `, tip of ${env.heads.join(', ')}` : ''})</span>}
          </>
        ) : (
          <span className="muted">Git couldn’t say what it’s on.</span>
        )}
        {branch && hasBranch(env, branch) && <span className="env-has-branch"> · its branch</span>}
        {env.changes ? <span className="muted"> · {env.changes} changed file{env.changes === 1 ? '' : 's'}</span> : null}
      </p>

      {env.switched && <SwitchPrompt env={env} sw={env.switched} act={act} />}

      {/* Left by Unity, mostly: a web app's checkout is where you work yourself, so its changes are yours. */}
      {env.kind === 'unity' && !env.worktree && <LingeringPanel envId={env.id} envName={env.name} changes={env.changes} />}

      {env.solution && (
        <section className="env-section env-server">
          <h3>Server</h3>
          <p className="env-status">
            <span className={`env-dot${env.server ? ' on' : live ? ' starting' : ''}`} aria-hidden="true" />
            {env.server ? (
              <>
                Running, {BY[env.server.by]} · up {since(env.server.since)} <span className="muted">· pid {env.server.pid}</span>
              </>
            ) : live ? (
              <>Building and starting ({live.config})…</>
            ) : (
              'Not running'
            )}
          </p>
          {env.staleServer && (
            <p className="small env-stale">
              Running <code>{env.staleServer}</code>’s code: {env.name} was switched to <code>{env.branch}</code> since it started. It stays that way until it restarts or you switch back.
            </p>
          )}
          {env.autoRestart && (
            <p className={`small env-auto${env.autoRestart.error ? ' error-text' : ' muted'}`}>
              {env.autoRestart.error
                ? `Didn’t restart by itself ${since(env.autoRestart.at)} ago when ${env.autoRestart.why}, because ${env.autoRestart.error}.`
                : `Restarted by itself ${since(env.autoRestart.at)} ago because ${env.autoRestart.why}.`}
            </p>
          )}
          {!compact && !env.worktree && <p className="small muted env-auto">When Workbench runs it, it restarts by itself when an agent takes {env.name}, and when its code or content changes (once the agent there finishes its turn). Switching its branch yourself asks first.</p>}
          <div className="env-actions">
            {running ? (
              <button type="button" className="btn small danger-quiet" disabled={busy !== null} onClick={() => void doing('stop', () => api.stopServer(env.id))} title={env.server?.by === 'rider' ? 'Stops the server Rider is running, so you can run it here or again in Rider' : 'Stops the server'}>
                {busy === 'stop' ? 'Stopping…' : 'Stop server'}
              </button>
            ) : (
              <>
                <select aria-label="Run configuration" value={chosen} onChange={(e) => setConfig(e.target.value)} disabled={busy !== null || env.configs.length === 0}>
                  {env.configs.length === 0 && <option value="">No run configurations</option>}
                  {env.configs.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn small primary" disabled={busy !== null || !chosen} onClick={run}>
                  {busy === 'run' ? 'Starting…' : 'Run server'}
                </button>
              </>
            )}
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => void doing('rider', () => api.openRider(env.id))} title={`Open ${env.solution} in Rider`}>
              Open in Rider
            </button>
          </div>
          {shownRun && (
            <div className="env-log">
              <button type="button" className="link-btn small" onClick={() => setShowLog(!showLog)}>
                {showLog ? '▾' : '▸'} {shownRun.live ? 'Output' : `Output of the ${shownRun.config} run, ${shownRun.exitCode === null ? 'ended' : `exited ${shownRun.exitCode}`}`}
              </button>
              {showLog &&
                (shownRun.live ? (
                  <div className="env-terminal">
                    <Suspense fallback={<div className="terminal-idle muted">Loading the terminal…</div>}>
                      <TerminalPane key={shownRun.id} sessionId={shownRun.id} path={`/api/environments/runs/${encodeURIComponent(shownRun.id)}/term`} onEnded={() => undefined} />
                    </Suspense>
                  </div>
                ) : (
                  <p className="muted small">Its output went with it; only a running server’s is kept.</p>
                ))}
            </div>
          )}
          {!compact && env.runs.length > 0 && <RunList runs={env.runs} />}
        </section>
      )}

      {env.tests && <TestsSection env={env} tests={env.tests} act={act} compact={compact} />}

      {env.unity && (
        <section className="env-section">
          <h3>Unity</h3>
          <p className="env-status">
            <span className={`env-dot${env.unity.open ? ' on' : ''}`} aria-hidden="true" />
            {env.unity.open ? 'Open' : 'Not open'} <span className="muted">· {env.unity.project}</span>
          </p>
          <div className="env-actions">
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => void doing('unity', () => api.openEnvUnity(env.id))}>
              {env.unity.open ? 'Bring Unity forward' : busy === 'unity' ? 'Opening…' : 'Open in Unity'}
            </button>
          </div>
        </section>
      )}

      {env.app && (
        <section className="env-section">
          <h3>App</h3>
          <p className="env-status">
            <span className={`env-dot${env.app.up ? ' on' : ''}`} aria-hidden="true" />
            {env.app.up ? 'Up' : 'Not answering'} <span className="muted">· {env.app.url}</span>
          </p>
          <div className="env-actions">
            <a className="btn small" href={env.app.url} target="_blank" rel="noreferrer">
              Open it
            </a>
          </div>
        </section>
      )}

      <footer className="pane-foot">
        <span aria-hidden="true">Environment</span>
        <span className="row-actions">
          <button type="button" className="btn small" title={env.worktree ? 'Finish its agent and remove the worktree, if nothing still uses it' : `Free ${env.name}: its agent leaves, its server and tests stop, if nothing still uses it`} onClick={() => setCleaning(true)}>
            Clean up…
          </button>
          {close && (
            <button type="button" className="btn small" title="Hide it here. Nothing stops: its server and Unity keep running." onClick={close}>
              Hide
            </button>
          )}
        </span>
      </footer>
      {cleaning && <CleanUpEnv env={env} act={act} close={() => setCleaning(false)} />}
      {swap && (
        <ConfirmDialog
          title={`Stop ${swap.name}’s server and run ${env.name}’s?`}
          yes="Stop it and run here"
          close={() => setSwap(null)}
          confirm={async () => {
            await api.stopServer(swap.id);
            setLogOf(null);
            setShowLog(true);
            await act(api.runServer(env.id, chosen));
          }}
        >
          <p>
            Only one server runs at a time: they share ports. {swap.name}’s is {swap.server ? BY[swap.server.by] : 'starting'}.
          </p>
        </ConfirmDialog>
      )}
    </article>
  );
}

/**
 * Cleaning up one environment: what it does, then what stops it (in use: Claude working or waiting on
 * you, uncommitted work) or asks first (Claude open, work not merged or pushed, a server or tests running).
 */
function CleanUpEnv({ env, act, close }: { env: EnvironmentInfo; act: (p: Promise<unknown>) => Promise<void>; close: () => void }) {
  const [check, setCheck] = useState<EnvCleanupCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[] | null>(null);
  const look = useCallback(() => {
    setError(null);
    api.envCleanup(env.id).then(setCheck, (e: Error) => setError(e.message));
  }, [env.id]);
  useEffect(look, [look]);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      // Only what you were shown is waved through: anything new since asks again.
      const r = await api.cleanUpEnv(env.id, (check?.asks.length ?? 0) > 0);
      await act(Promise.resolve());
      if (r.notes.length === 0) return close();
      setNotes(r.notes);
    } catch (e) {
      setError((e as Error).message);
      look();
    } finally {
      setBusy(false);
    }
  };
  const nothing = check !== null && check.does.length === 0;
  const stopped = check !== null && check.stops.length > 0;
  return (
    <Dialog title={`Clean up ${env.name}?`} role="alertdialog" close={close}>
      {notes ? (
        <>
          <p>Cleaned up.</p>
          <ul className="small">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      ) : check === null ? (
        !error && <p className="muted">Looking at what’s there…</p>
      ) : nothing ? (
        <p className="muted">Nothing to clean up here: no agent, and no server or tests running.{check.asks.length > 0 ? ` ${check.asks.join(' ')}` : ''}</p>
      ) : (
        <>
          <ul className="small">{check.does.map((d) => <li key={d}>{d}</li>)}</ul>
          {stopped && (
            <div className="env-cleanup-stops">
              <p><strong>It’s still in use:</strong></p>
              <ul className="small error-text">{check.stops.map((d) => <li key={d}>{d}</li>)}</ul>
            </div>
          )}
          {!stopped && check.asks.length > 0 && (
            <div className="env-cleanup-asks">
              <p><strong>Before you do:</strong></p>
              <ul className="small">{check.asks.map((d) => <li key={d}>{d}</li>)}</ul>
            </div>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" autoFocus onClick={close}>
          {notes || nothing ? 'Close' : 'Cancel'}
        </button>
        {!notes && check && !nothing && (
          stopped ? (
            <button type="button" className="btn" disabled={busy} onClick={look}>
              Look again
            </button>
          ) : (
            <button type="button" className="btn danger" disabled={busy} onClick={() => void go()}>
              {busy ? 'Cleaning up…' : check.asks.length > 0 ? 'Clean up anyway' : 'Clean up'}
            </button>
          )
        )}
      </div>
    </Dialog>
  );
}

/**
 * The one prompt about a branch switched by hand: what happened to the agent there (loud while it's still
 * working on your branch), the server still on the old code, and a parked agent to move back in.
 */
function SwitchPrompt({ env, sw, act }: { env: EnvironmentInfo; sw: BranchSwitch; act: (p: Promise<unknown>) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const go = async (p: () => Promise<unknown>) => {
    setBusy(true);
    await act(p());
    setBusy(false);
  };
  const answer = (a: Parameters<typeof api.answerSwitch>[1]) => void go(() => api.answerSwitch(env.id, a));
  const a = sw.agent;
  const loud = a?.outcome === 'busy';
  return (
    <section className={`switch-prompt${loud ? ' loud' : ''}`} aria-live="polite">
      <header className="switch-head">
        <h3>{switchHeadline(env.name, sw)}</h3>
        <button type="button" className="btn small" disabled={busy} title="Put this away. Nothing changes." onClick={() => answer('dismiss')}>
          Dismiss
        </button>
      </header>
      {a && (
        <div className="switch-part">
          <p>{agentLine(a, env.name)}</p>
          {a.files.length > 0 && (
            <p className="small muted">
              Came along: {a.files.slice(0, 8).join(', ')}
              {a.files.length > 8 ? `, and ${a.files.length - 8} more` : ''}
            </p>
          )}
          <div className="env-actions">
            {a.outcome === 'busy' && (
              <button type="button" className="btn small primary" disabled={busy} title="Its Claude is closed (conversation saved) and it leaves the checkout as soon as its turn ends" onClick={() => answer('park')}>
                Park it
              </button>
            )}
            {(a.outcome === 'busy' || a.outcome === 'park-when-done') && (
              <button type="button" className="btn small" disabled={busy} title={`Puts ${env.name} back on ${sw.from}`} onClick={() => answer('switch-back')}>
                Switch back
              </button>
            )}
            {(a.outcome === 'released' || a.outcome === 'closed-and-released') && (
              <button type="button" className="btn small" disabled={busy} title="A worktree is made on its branch, then its Claude carries on there" onClick={() => void go(() => api.startClaude(a.sessionId))}>
                Resume in a worktree
              </button>
            )}
          </div>
        </div>
      )}
      {sw.server && (
        <div className="switch-part">
          <p>{serverLine(sw.server, sw.from, sw.to)}</p>
          {sw.server.answer === null && (
            <div className="env-actions">
              {sw.server.by === 'workbench' && (
                <button type="button" className="btn small primary" disabled={busy} title="Restarts it as an agent taking the checkout does, once the agent there has finished its turn" onClick={() => answer('restart')}>
                  Restart on {sw.to}
                </button>
              )}
              <button type="button" className="btn small" disabled={busy} onClick={() => answer('leave')}>
                Leave it
              </button>
            </div>
          )}
        </div>
      )}
      {sw.moveBack && (
        <div className="switch-part">
          <p>
            {sw.moveBack.name}’s agent is parked on <code>{sw.to}</code>.
          </p>
          <div className="env-actions">
            <button type="button" className="btn small primary" disabled={busy} onClick={() => void go(() => api.moveIn(sw.moveBack!.sessionId, env.id))}>
              Move it back in here
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Its tests: the command, Run or Stop, how the last run went, and a running one's output. */
function TestsSection({ env, tests, act, compact }: { env: EnvironmentInfo; tests: { command: string; run: TestRun | null }; act: (p: Promise<unknown>) => Promise<void>; compact: boolean }) {
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(!compact);
  const run = tests.run;
  const doing = async (p: () => Promise<unknown>) => {
    setBusy(true);
    await act(p());
    setBusy(false);
  };
  return (
    <section className="env-section env-tests">
      <h3>Tests</h3>
      <p className="env-status">
        <span className={`env-dot${run?.live ? ' starting' : run && run.exitCode === 0 ? ' on' : run ? ' bad' : ''}`} aria-hidden="true" />
        {run?.live ? `Running, ${since(run.startedAt)} so far` : run ? (run.exitCode === 0 ? `Passed ${since(run.endedAt ?? run.startedAt)} ago` : `Failed ${since(run.endedAt ?? run.startedAt)} ago (exit ${run.exitCode ?? '?'})`) : 'Not run here yet'}
        <span className="muted"> · <code>{tests.command}</code></span>
      </p>
      <div className="env-actions">
        {run?.live ? (
          <button type="button" className="btn small danger-quiet" disabled={busy} onClick={() => void doing(() => api.stopTests(env.id))}>
            Stop tests
          </button>
        ) : (
          <button type="button" className="btn small" disabled={busy} onClick={() => (setShow(true), void doing(() => api.runTests(env.id)))}>
            {busy ? 'Starting…' : 'Run tests'}
          </button>
        )}
      </div>
      {run && (
        <div className="env-log">
          <button type="button" className="link-btn small" onClick={() => setShow(!show)}>
            {show ? '▾' : '▸'} {run.live ? 'Output' : 'What it printed'}
          </button>
          {show &&
            (run.live ? (
              <div className="env-terminal">
                <Suspense fallback={<div className="terminal-idle muted">Loading the terminal…</div>}>
                  <TerminalPane key={run.id} sessionId={run.id} path={`/api/environments/tests/${encodeURIComponent(run.id)}/term`} onEnded={() => undefined} />
                </Suspense>
              </div>
            ) : (
              <TestOutput envId={env.id} runId={run.id} />
            ))}
        </div>
      )}
    </section>
  );
}

/** A finished test run's output, scrolled to its end, where the summary is. */
function TestOutput({ envId, runId }: { envId: string; runId: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    api.testOutput(envId).then(
      (r) => setText(r.text),
      () => setText(''),
    );
  }, [envId, runId]);
  return (
    <pre className="env-test-output" ref={(el) => {
        if (el) el.scrollTop = el.scrollHeight;
      }}>
      {text === null ? 'Reading it…' : text.trim() || 'It printed nothing.'}
    </pre>
  );
}

function RunList({ runs }: { runs: ServerRun[] }) {
  const past = runs.filter((r) => !r.live).slice(0, 5);
  if (past.length === 0) return null;
  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <details className="env-runs">
      <summary className="small muted">Recent runs from here</summary>
      <ul>
        {past.map((r) => (
          <li key={r.id} className="small">
            {fmt(r.startedAt)} · {r.config}
            {r.endedAt && <span className="muted"> · ran {dur(r.startedAt, r.endedAt)}</span>}
            {r.exitCode !== null && r.exitCode !== 0 && r.exitCode !== 130 && <span className="error-text"> · exited {r.exitCode}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function dur(a: string, b: string): string {
  const s = Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
