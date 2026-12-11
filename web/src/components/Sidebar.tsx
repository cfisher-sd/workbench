import { useState } from 'react';
import { lightLevel, type Lights } from '../../../shared/lights.ts';
import type { BannerState, Meeting } from '../../../shared/meetings.ts';
import { TAB_LABELS } from '../../../shared/tabs.ts';
import type { TabId } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { go, type Route } from '../route.ts';
import { MeetingNotice } from './MeetingNotice.tsx';
import type { Item } from '../../../shared/items.ts';
import { lookOf } from '../../../shared/look.ts';
import { projectFocus, projectList } from '../../../shared/projects.ts';
import type { CSSProperties } from 'react';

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
  items: readonly Item[];
  /** Narrowed to a rail: numbers, lights and project dots, no labels. */
  collapsed: boolean;
  toggle: () => void;
}

export function Sidebar({ tabs, lights, route, launchd, quickAdd, live, now, warning, hideWarning, items, collapsed, toggle }: Props) {
  // The project on screen: the one shown, or the one holding the item or initiative shown.
  const focus = route.kind === 'tab' && route.tab === 'projects' && route.focus ? route.focus.replace(/^board:/, '') : null;
  const shownProject = focus ? (focus === 'loose' ? 'loose' : projectFocus(items, focus)) : null;
  return (
    <nav className={`sidebar${collapsed ? ' collapsed' : ''}`} aria-label="Tabs">
      <div className="brand">
        <img src="/icon.svg" alt="" width={28} height={28} />
        <span className="brand-name">Workbench</span>
        <button type="button" className="sidebar-toggle" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'} title={`${collapsed ? 'Expand' : 'Collapse'} the sidebar (⌘\\)`} onClick={toggle}>
          {collapsed ? '›' : '‹'}
        </button>
      </div>
      {collapsed ? (
        // No room for the notice: a warning shows as a clock in its colour, which opens the sidebar.
        warning && (
          <button type="button" className={`notice-mini notice-${warning.level}`} title={`${warning.meeting.title}: open the sidebar to see it`} aria-label={`Meeting: ${warning.meeting.title}. Open the sidebar`} onClick={toggle}>
            ⏰
          </button>
        )
      ) : (
        <MeetingNotice warning={warning} live={live} now={now} hide={hideWarning} />
      )}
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
              {tab === 'projects' && <ProjectLinks projects={projectList(items).filter((p) => p.status === 'open')} shown={shownProject} />}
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

/** Each open project under the Projects tab, its colour beside it: press one to open it. */
function ProjectLinks({ projects, shown }: { projects: readonly Item[]; shown: string | null }) {
  if (projects.length === 0) return null;
  return (
    <ul className="tab-projects" aria-label="Projects">
      {projects.map((p) => (
        <li key={p.id}>
          <button
            type="button"
            className={`tab-project${shown === p.id ? ' current' : ''}`}
            aria-current={shown === p.id ? 'page' : undefined}
            title={p.title}
            onClick={() => go({ kind: 'tab', tab: 'projects', focus: p.id })}
          >
            <span className="tab-project-dot" style={{ '--look-hue': lookOf(p.id).hue } as CSSProperties} aria-hidden="true" />
            <span className="tab-project-name">{p.title}</span>
          </button>
        </li>
      ))}
    </ul>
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
