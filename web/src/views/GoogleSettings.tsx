import { useCallback, useEffect, useRef, useState } from 'react';
import type { GoogleStatus } from '../../../shared/calendar.ts';
import { api } from '../api.ts';

/** Settings → Integrations → Google Calendar: import the client, sign in, test, sign out. */
export function GoogleSettings() {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api.googleStatus().then(setStatus, () => {});
  }, []);

  // Sign-in finishes in another tab: read the status again when you come back.
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(null);
  };

  if (!status) return <div className="card">Loading…</div>;

  const step = !status.clientImported ? 1 : !status.signedIn || status.needsSignIn ? 2 : 3;

  return (
    <div className="card">
      <h2>Google Calendar</h2>
      <p className="muted">
        Workbench reads your primary calendar through the Google Calendar API, read-only, every 3 minutes. It needs a Desktop app OAuth client
        from a Google Cloud project: the README’s “Google Calendar setup” walks through it.
      </p>

      <ol className="setup-steps">
        <li className={step > 1 ? 'done' : step === 1 ? 'current' : ''}>
          <strong>Import the client file.</strong>{' '}
          {status.clientImported ? (
            <span className="muted">Client {status.clientIdPrefix} is in the Keychain. Delete the downloaded file.</span>
          ) : (
            <span className="muted">The JSON you downloaded when you created the Desktop app client.</span>
          )}
          <div className="row-actions wrap">
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              className="visually-hidden"
              aria-label="Google OAuth client file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f)
                  void run('import', async () => {
                    setStatus(await api.importGoogleClient(await f.text()));
                    setMessage({ ok: true, text: 'Client imported. Now sign in with Google.' });
                  });
              }}
            />
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => file.current?.click()}>
              {status.clientImported ? 'Import a different file' : 'Import client file'}
            </button>
          </div>
        </li>
        <li className={step > 2 ? 'done' : step === 2 ? 'current' : ''}>
          <strong>Sign in with Google.</strong>{' '}
          {status.needsSignIn ? (
            <span className="error">Google rejected the stored sign-in.</span>
          ) : status.signedIn ? (
            <span className="muted">Signed in.</span>
          ) : (
            <span className="muted">Google’s consent page opens in a new tab and asks for read-only calendar access.</span>
          )}
          <div className="row-actions wrap">
            <button
              type="button"
              className={`btn small${step === 2 ? ' primary' : ''}`}
              disabled={!status.clientImported || busy !== null}
              onClick={() =>
                run('signin', async () => {
                  const { url } = await api.googleSignIn();
                  window.open(url, '_blank', 'noopener');
                  setMessage({ ok: true, text: 'Finish in the Google tab, then come back here.' });
                })
              }
            >
              {status.needsSignIn ? 'Sign in again' : status.signedIn ? 'Sign in again' : 'Sign in with Google'}
            </button>
          </div>
        </li>
        <li className={step === 3 ? 'current' : ''}>
          <strong>Test.</strong> <span className="muted">Reads this week’s events once.</span>
          <div className="row-actions wrap">
            <button
              type="button"
              className="btn small"
              disabled={!status.signedIn || busy !== null}
              onClick={() =>
                run('test', async () => {
                  const r = await api.googleTest();
                  setMessage({ ok: r.ok, text: r.message });
                })
              }
            >
              {busy === 'test' ? 'Testing…' : 'Test'}
            </button>
          </div>
        </li>
      </ol>

      {message && (
        <p className={message.ok ? 'ok' : 'error'} role="status">
          {message.text}
        </p>
      )}

      {(status.signedIn || status.clientImported) && (
        <div className="row-actions wrap danger-zone">
          {status.signedIn && (
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => run('signout', async () => setStatus(await api.googleSignOut()))}>
              Sign out
            </button>
          )}
          {status.clientImported && (
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => run('remove', async () => setStatus(await api.removeGoogleClient()))}>
              Remove client
            </button>
          )}
          <span className="muted small">Sign out revokes the token at Google. Remove deletes the client too.</span>
        </div>
      )}
      <p className="muted small">
        Redirect address: <code>{status.redirectUri}</code> (Desktop app clients accept it without registering).
      </p>
    </div>
  );
}
