import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Health } from '../../shared/api.ts';
import { lightLevel, offLights, type Lights } from '../../shared/lights.ts';
import type { Settings } from '../../shared/settings.ts';
import { TAB_LABELS, visibleTabs } from '../../shared/tabs.ts';
import { api, subscribe } from './api.ts';
import { ShortcutsHelp } from './components/ShortcutsHelp.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { go, useRoute } from './route.ts';
import { shortcutList, useShortcuts } from './shortcuts.ts';
import { Placeholder } from './views/Placeholder.tsx';
import { SettingsView } from './views/SettingsView.tsx';

export function App() {
  const route = useRoute();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [lights, setLights] = useState<Lights>(offLights);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    Promise.all([api.settings(), api.lights(), api.health()])
      .then(([s, l, h]) => {
        setSettings(s);
        setLights(l);
        setHealth(h);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return subscribe((e) => {
      if (e.type === 'lights') setLights(e.lights);
      if (e.type === 'settings') setSettings(e.settings);
    });
  }, []);

  const tabs = useMemo(() => (settings ? visibleTabs(settings.tabs.order, settings.tabs.hidden) : []), [settings]);

  // Home goes to the first tab.
  useEffect(() => {
    if (route.kind === 'home' && tabs[0]) {
      go({ kind: 'tab', tab: tabs[0] });
    }
  }, [route, tabs]);

  // Being on a tab acknowledges its green light, including reasons that arrive while you're there.
  const currentTab = route.kind === 'tab' ? route.tab : null;
  const currentGreen = currentTab ? lights[currentTab].green : null;
  useEffect(() => {
    if (currentTab && currentGreen) {
      api.ackLight(currentTab).then(setLights).catch(() => {});
    }
  }, [currentTab, currentGreen]);

  // Any red light shows in the window's title, so it reads in the app window's title bar too.
  useEffect(() => {
    const red = tabs.some((t) => lightLevel(lights[t]) === 'red');
    document.title = red ? '● Workbench' : 'Workbench';
  }, [lights, tabs]);

  const toggleHelp = useCallback(() => setHelp((h) => !h), []);
  const closeHelp = useCallback(() => setHelp(false), []);
  useShortcuts(tabs, toggleHelp, closeHelp);

  const save = useCallback(async (next: Settings) => {
    setSettings(next);
    setSettings(await api.saveSettings(next));
  }, []);

  if (error) {
    return <div className="fatal">Couldn’t reach the Workbench server: {error}</div>;
  }
  if (!settings) {
    return <div className="fatal">Loading…</div>;
  }

  return (
    <div className="app">
      <Sidebar tabs={tabs} lights={lights} route={route} launchd={health?.launchd ?? false} />
      <main className="main">
        {route.kind === 'tab' && <Placeholder tab={route.tab} />}
        {route.kind === 'settings' && (
          <SettingsView section={route.section} settings={settings} save={save} lights={lights} health={health} />
        )}
      </main>
      {help && <ShortcutsHelp shortcuts={shortcutList(tabs, TAB_LABELS)} close={closeHelp} />}
    </div>
  );
}
