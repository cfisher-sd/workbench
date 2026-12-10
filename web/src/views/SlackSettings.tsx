import { useState } from 'react';
import type { Settings } from '../../../shared/settings.ts';
import { api } from '../api.ts';

/** Slack through the Claude bridge: on or off, how often, which model, and a test. */
export function SlackSettings({ settings, save }: { settings: Settings; save: (s: Settings) => Promise<void> }) {
  const sl = settings.slack;
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const set = (p: Partial<Settings['slack']>) => void save({ ...settings, slack: { ...sl, ...p } });
  return (
    <div className="card">
      <h2>Slack</h2>
      <p className="muted small">
        Workbench reads Slack by running Claude headless with your claude.ai Slack connector, allowed only Slack’s read tools: it can’t post, react or change anything, and Workbench keeps no Slack
        token. Each refresh is a Claude run (a few cents on Haiku).
      </p>
      <div className="form-grid">
        <label htmlFor="sl-on">Slack tab</label>
        <label className="check">
          <input id="sl-on" type="checkbox" checked={sl.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Read Slack every
          <input type="number" min={5} max={120} value={sl.everyMinutes} aria-label="Minutes" style={{ width: 64 }} onChange={(e) => Number(e.target.value) >= 5 && set({ everyMinutes: Number(e.target.value) })} /> minutes
        </label>
        <label htmlFor="sl-model">Model</label>
        <select id="sl-model" value={sl.model} onChange={(e) => set({ model: e.target.value })}>
          {['haiku', 'sonnet', 'opus'].map((m) => (
            <option key={m} value={m}>
              {m === 'haiku' ? 'Haiku (cheapest, fine for this)' : m === 'sonnet' ? 'Sonnet' : 'Opus'}
            </option>
          ))}
        </select>
        <label htmlFor="sl-team">Workspace id</label>
        <div>
          <input id="sl-team" defaultValue={sl.teamId} placeholder="T01ABCDEF" style={{ width: 160 }} onBlur={(e) => e.target.value.trim() !== sl.teamId && set({ teamId: e.target.value })} />
          <p className="muted small">
            Optional. With it, Open in Slack goes straight to the Slack app instead of a browser tab. Find it by opening Slack in a browser: it’s the T… part of app.slack.com/client/<strong>T…</strong>/.
            {sl.teamId ? ' Saved.' : ''}
          </p>
        </div>
      </div>
      <div className="row-actions">
        <button
          type="button"
          className="btn small"
          disabled={testing}
          onClick={async () => {
            setTesting(true);
            setResult(await api.testSlack().catch((e: Error) => ({ ok: false, message: e.message })));
            setTesting(false);
          }}
        >
          {testing ? 'Testing…' : 'Test Slack'}
        </button>
        {sl.userId && <span className="muted small">Your Slack id: {sl.userId}</span>}
      </div>
      {result && <p className={result.ok ? 'muted small' : 'error small'}>{result.message}</p>}
    </div>
  );
}
