import { useEffect, useState } from 'react';
import { api, type DataInfo } from '../api.ts';
import { ago } from '../time.ts';

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Settings → Data: where the database is, and its backups. */
export function DataSettings() {
  const [info, setInfo] = useState<DataInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.dataInfo().then(setInfo, (e: Error) => setError(e.message));
  }, []);
  const now = Date.now();

  return (
    <>
      <div className="card">
        <h2>Database</h2>
        <p className="muted">
          Everything Workbench keeps (initiatives and tasks, Workshop, Jira tickets, settings) is in one SQLite file on this Mac. Secrets aren’t: they’re in
          the Keychain.
        </p>
        {info && (
          <p>
            <code className="path">{info.file}</code>
            <br />
            <span className="muted small">
              {size(info.size)} · schema version {info.schema}
            </span>
          </p>
        )}
      </div>
      <div className="card">
        <div className="inbox-head">
          <h2>Backups</h2>
          <button
            type="button"
            className="btn small primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                setInfo(await api.backUp());
                setError(null);
              } catch (e) {
                setError((e as Error).message);
              }
              setBusy(false);
            }}
          >
            {busy ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
        <p className="muted">
          A copy is made each day Workbench runs, and whenever you click Back up now; the newest 14 are kept. To restore one, quit Workbench, then copy it over{' '}
          <code>workbench.db</code> (and delete <code>workbench.db-wal</code> if it’s there).
        </p>
        {error && <p className="error">{error}</p>}
        {info && info.backups.length === 0 && <p className="muted">No backups yet.</p>}
        {info && info.backups.length > 0 && (
          <>
            <p className="muted small">
              In <code className="path">{info.backupDir}</code>
            </p>
            <ul className="backup-list">
              {info.backups.map((b) => (
                <li key={b.name}>
                  <code>{b.name}</code>
                  <span className="muted small">
                    {size(b.size)} · {ago(b.at, now)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
