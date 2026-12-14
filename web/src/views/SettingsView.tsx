import { useState } from 'react';
import { SlackSettings } from './SlackSettings.tsx';
import type { Health } from '../../../shared/api.ts';
import { lightLevel, type Lights } from '../../../shared/lights.ts';
import type { Settings } from '../../../shared/settings.ts';
import { ALL_TABS, moveTabBy, TAB_LABELS } from '../../../shared/tabs.ts';
import type { TabId } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { go, SECTION_LABELS, SETTINGS_SECTIONS, type SettingsSection } from '../route.ts';
import type { JiraState } from '../../../shared/jira.ts';
import { GoogleSettings } from './GoogleSettings.tsx';
import { AgentSettings } from './AgentSettings.tsx';
import { DataSettings } from './DataSettings.tsx';
import { JiraSettings } from './JiraSettings.tsx';
import { MeetingSettings } from './MeetingSettings.tsx';

interface Props {
  section: SettingsSection;
  settings: Settings;
  save: (s: Settings) => Promise<void>;
  lights: Lights;
  health: Health | null;
  jira: JiraState | null;
}

export function SettingsView({ section, settings, save, lights, health, jira }: Props) {
  return (
    <section className="page">
      <h1>Settings</h1>
      <div className="subtabs" role="tablist" aria-label="Settings sections">
        {SETTINGS_SECTIONS.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={s === section}
            className={`subtab${s === section ? ' current' : ''}`}
            onClick={() => go({ kind: 'settings', section: s })}
          >
            {SECTION_LABELS[s]}
          </button>
        ))}
      </div>
      {section === 'tabs' && <TabsSettings settings={settings} save={save} />}
      {section === 'lights' && <LightsSettings settings={settings} save={save} lights={lights} />}
      {section === 'integrations' && (
        <>
          <GoogleSettings />
          <JiraSettings jira={jira} />
          <SlackSettings settings={settings} save={save} />
          <IntegrationsSettings />
        </>
      )}
      {section === 'meetings' && <MeetingSettings settings={settings} save={save} />}
      {section === 'agents' && <AgentSettings settings={settings} save={save} />}
      {section === 'data' && <DataSettings />}
      {section === 'general' && <GeneralSettings health={health} />}
    </section>
  );
}

function TabsSettings({ settings, save }: { settings: Settings; save: Props['save'] }) {
  const { order, hidden } = settings.tabs;
  const setTabs = (next: Partial<Settings['tabs']>) => save({ ...settings, tabs: { ...settings.tabs, ...next } });
  return (
    <div className="card">
      <h2>Sidebar tabs</h2>
      <p className="muted">Order sets the sidebar and ⌘1–⌘9. Hidden tabs leave the sidebar.</p>
      <ol className="tab-order">
        {order.map((tab, i) => (
          <li key={tab}>
            <label className="check">
              <input
                type="checkbox"
                checked={!hidden.includes(tab)}
                onChange={(e) => setTabs({ hidden: e.target.checked ? hidden.filter((t) => t !== tab) : [...hidden, tab] })}
              />
              {TAB_LABELS[tab]}
            </label>
            <span className="row-actions">
              <button type="button" className="btn small" disabled={i === 0} aria-label={`Move ${TAB_LABELS[tab]} up`} onClick={() => setTabs({ order: moveTabBy(order, tab, -1) })}>
                ↑
              </button>
              <button
                type="button"
                className="btn small"
                disabled={i === order.length - 1}
                aria-label={`Move ${TAB_LABELS[tab]} down`}
                onClick={() => setTabs({ order: moveTabBy(order, tab, 1) })}
              >
                ↓
              </button>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function LightsSettings({ settings, save, lights }: { settings: Settings; save: Props['save']; lights: Lights }) {
  const [error, setError] = useState<string | null>(null);
  const setPref = (tab: TabId, side: 'green' | 'red', on: boolean) =>
    save({ ...settings, lights: { ...settings.lights, [tab]: { ...settings.lights[tab], [side]: on } } });
  const test = (tab: TabId, level: 'green' | 'red') => api.testLight(tab, level).then(() => setError(null), (e: Error) => setError(e.message));
  return (
    <div className="card">
      <h2>Sidebar lights</h2>
      <p className="muted">
        Green: something new since your last visit; opening the tab puts it out. Red flashes while something is critical. Until the tabs have
        real sources, use the test buttons.
      </p>
      <table className="lights-table">
        <thead>
          <tr>
            <th scope="col">Tab</th>
            <th scope="col">Now</th>
            <th scope="col">Green</th>
            <th scope="col">Red</th>
            <th scope="col">Test</th>
          </tr>
        </thead>
        <tbody>
          {ALL_TABS.map((tab) => (
            <tr key={tab}>
              <th scope="row">{TAB_LABELS[tab]}</th>
              <td>
                <span className={`light light-${lightLevel(lights[tab])}`} title={lights[tab].red ?? lights[tab].green ?? 'Off'} />
              </td>
              <td>
                <input type="checkbox" aria-label={`${TAB_LABELS[tab]} green light`} checked={settings.lights[tab].green} onChange={(e) => setPref(tab, 'green', e.target.checked)} />
              </td>
              <td>
                <input type="checkbox" aria-label={`${TAB_LABELS[tab]} red light`} checked={settings.lights[tab].red} onChange={(e) => setPref(tab, 'red', e.target.checked)} />
              </td>
              <td className="row-actions">
                <button type="button" className="btn small" onClick={() => test(tab, 'green')}>
                  Green
                </button>
                <button type="button" className="btn small" onClick={() => test(tab, 'red')}>
                  Red
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn" onClick={() => api.clearTestLights().then(() => setError(null), (e: Error) => setError(e.message))}>
        Clear test lights
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function IntegrationsSettings() {
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="card">
      <h2>macOS Keychain</h2>
      <p className="muted">
        Secrets (like Google’s client and sign-in) are kept in the Keychain under the service <code>workbench</code>, never in a file.
      </p>
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setResult(await api.checkSecrets().catch((e: Error) => ({ ok: false, error: e.message })));
          setBusy(false);
        }}
      >
        {busy ? 'Testing…' : 'Test the Keychain'}
      </button>
      {result && (
        <p className={result.ok ? 'ok' : 'error'} role="status">
          {result.ok ? 'The Keychain works: a test secret was written, read back and deleted.' : `The Keychain failed: ${result.error}`}
        </p>
      )}
    </div>
  );
}

function GeneralSettings({ health }: { health: Health | null }) {
  if (!health) {
    return <div className="card">Loading…</div>;
  }
  return (
    <div className="card">
      <h2>About this Workbench</h2>
      <dl className="facts">
        <dt>Version</dt>
        <dd>{health.version}</dd>
        <dt>Address</dt>
        <dd>
          <code>http://localhost:{health.port}</code>
        </dd>
        <dt>Data folder</dt>
        <dd>
          <code>{health.dataDir}</code>
        </dd>
        <dt>Projects folder</dt>
        <dd>
          <code>{health.projectsDir}</code> <span className="muted small">(set WORKBENCH_PROJECTS_DIR to move it)</span>
        </dd>
        <dt>Started</dt>
        <dd>{new Date(health.startedAt).toLocaleString()}</dd>
        <dt>Runs from</dt>
        <dd>{health.launchd ? 'Its LaunchAgent: it starts at login, and Restart works.' : 'A terminal (npm start). Restart starts a copy of it on its own, logging to server.log in its data folder.'}</dd>
      </dl>
    </div>
  );
}
