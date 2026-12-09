import { useEffect, useState } from 'react';
import type { JiraState } from '../../../shared/jira.ts';
import { api } from '../api.ts';
import { ago } from '../time.ts';

/** Settings → Integrations → Jira: site, email and API token; test, sync, disconnect. */
export function JiraSettings({ jira }: { jira: JiraState | null }) {
  const [site, setSite] = useState('');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [tokenSaved, setTokenSaved] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api.jiraCredentials().then((c) => {
      setSite(c.site);
      setEmail(c.email);
      setTokenSaved(c.tokenSaved);
    }, () => {});
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    }
    setBusy(null);
  };

  return (
    <div className="card">
      <h2>Jira</h2>
      <p className="muted">
        A feed into Initiatives and Tasks, read-only: Workbench never changes Jira. Tickets assigned to you arrive in the Tasks tab’s inbox, and an
        item closes when all its linked tickets are done (and reopens if one comes back). Create a token at{' '}
        <a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer noopener">
          id.atlassian.com → Security → API tokens
        </a>
        ; it goes in the Keychain.
      </p>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void run('save', async () => {
            const r = await api.saveJiraCredentials({ site, email, ...(token.trim() ? { token: token.trim() } : {}) });
            setTokenSaved(r.tokenSaved);
            setToken('');
            setMessage({ ok: true, text: r.tokenSaved ? 'Saved. Syncing with Jira…' : 'Saved. Add an API token to connect.' });
          });
        }}
      >
        <label htmlFor="jira-site">Site</label>
        <input id="jira-site" value={site} onChange={(e) => setSite(e.target.value)} placeholder="https://yourcompany.atlassian.net" />
        <label htmlFor="jira-email">Email</label>
        <input id="jira-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        <label htmlFor="jira-token">API token</label>
        <input
          id="jira-token"
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={tokenSaved ? 'Saved in the Keychain. Paste a new one to replace it.' : 'Paste your API token'}
        />
        <span />
        <span className="row-actions wrap">
          <button type="submit" className="btn primary small" disabled={busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="btn small"
            disabled={!tokenSaved || busy !== null}
            onClick={() =>
              run('test', async () => {
                const r = await api.testJira();
                setMessage({ ok: r.ok, text: r.message });
              })
            }
          >
            {busy === 'test' ? 'Testing…' : 'Test'}
          </button>
          <button type="button" className="btn small" disabled={!tokenSaved || busy !== null} onClick={() => run('sync', async () => void (await api.syncJira()))}>
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}
          </button>
          {tokenSaved && (
            <button
              type="button"
              className="btn small"
              disabled={busy !== null}
              onClick={() =>
                run('disconnect', async () => {
                  await api.disconnectJira();
                  setTokenSaved(false);
                  setMessage({ ok: true, text: 'Disconnected. The token is gone from the Keychain; your items keep their links.' });
                })
              }
            >
              Disconnect
            </button>
          )}
        </span>
      </form>
      {message && (
        <p className={message.ok ? 'ok' : 'error'} role="status">
          {message.text}
        </p>
      )}
      {jira?.configured && (
        <p className="muted small">
          {jira.error ? <span className="error">{jira.error}</span> : jira.lastSync ? <>Last synced {ago(jira.lastSync, Date.now())}{jira.user ? ` as ${jira.user}` : ''}. </> : 'Not synced yet. '}
          {Object.keys(jira.tickets).length} tickets known, {jira.inbox.length} in the inbox. Syncs every 3 minutes.
        </p>
      )}
    </div>
  );
}
