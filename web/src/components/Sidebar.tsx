import { useState } from 'react';
import { lightLevel, type Lights } from '../../../shared/lights.ts';
import type { BannerState, Meeting } from '../../../shared/meetings.ts';
import { TAB_LABELS } from '../../../shared/tabs.ts';
import type { TabId } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { go, type Route } from '../route.ts';
import { MeetingNotice } from './MeetingNotice.tsx';

interface Props {
  tabs: readonly TabId[];
  lights: Lights;
  route: Route;
  launchd: boolean;
  quickAdd: () => void;
  live: readonly Meeting[];
  now: number;
  warning: BannerState | null;
  hideWarning: (key: string) => void;
}

export function Sidebar({ tabs, lights, route, launchd, quickAdd, live, now, warning, hideWarning }: Props) {
  return (
    <nav className="sidebar" aria-label="Tabs">
      <div className="brand">
        <img src="/icon.svg" alt="" width={28} height={28} />
        <span className="brand-name">Workbench</span>
      </div>
      <MeetingNotice warning={warning} live={live} now={now} hide={hideWarning} />
      <ul className="tabs">
        {tabs.map((tab, i) => {
          const light = lights[tab];
          const level = lightLevel(light);
          const reason = light.red ?? light.green;
          const current = route.kind === 'tab' && route.tab === tab;
          return (
            <li key={tab}>
              <button
                type="button"
                className={`tab${current ? ' current' : ''}`}
                aria-current={current ? 'page' : undefined}
                title={`${TAB_LABELS[tab]} (⌘${i + 1})`}
                onClick={() => {
                  if (current) {
                    document.querySelector('.main')?.scrollTo({ top: 0 });
                  }
                  go({ kind: 'tab', tab });
                }}
              >
                <span className="tab-num">{i + 1}</span>
                <span className="tab-label">{TAB_LABELS[tab]}</span>
                <span className={`light light-${level}`} title={reason ?? undefined}>
                  {reason && <span className="visually-hidden">{reason}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="sidebar-foot">
        <button type="button" className="icon-btn" title="Improve Workbench (⌘I)" aria-label="Improve Workbench" onClick={quickAdd}>
          ✎
        </button>
        <button
          type="button"
          className={`icon-btn${route.kind === 'settings' ? ' current' : ''}`}
          title="Settings (⌘,)"
          aria-label="Settings"
          onClick={() => go({ kind: 'settings', section: 'tabs' })}
        >
          ⚙
        </button>
        <RestartButton launchd={launchd} />
      </div>
    </nav>
  );
}

function RestartButton({ launchd }: { launchd: boolean }) {
  const [busy, setBusy] = useState(false);
  const restart = async () => {
    if (!launchd) {
      window.alert('Restart only works when Workbench runs from its LaunchAgent (scripts/install-launch-agent.sh). Stop and start it by hand.');
      return;
    }
    setBusy(true);
    try {
      const before = (await api.health()).startedAt;
      await api.restart();
      // Wait for a new server to answer, then reload.
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const h = await api.health().catch(() => null);
        if (h && h.startedAt !== before) {
          window.location.reload();
          return;
        }
      }
      window.alert('Workbench didn’t come back within a minute. Check ~/Library/Logs/Workbench.');
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  return (
    <button type="button" className="icon-btn" title={busy ? 'Restarting…' : 'Restart Workbench'} aria-label="Restart Workbench" disabled={busy} onClick={restart}>
      {busy ? '…' : '⏻'}
    </button>
  );
}
