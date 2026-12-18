import { useEffect, useState } from 'react';
import { span, statusTitle, type ServerStatus } from '../../../shared/serverStatus.ts';
import { lightLevel, type Lights } from '../../../shared/lights.ts';
import type { BannerState, Meeting } from '../../../shared/meetings.ts';
import { TAB_LABELS } from '../../../shared/tabs.ts';
import type { TabId } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { go, type Route } from '../route.ts';
import { MeetingNotice } from './MeetingNotice.tsx';
import { projectIconUrl } from './ItemIcon.tsx';
import type { Item } from '../../../shared/items.ts';
import { projectFocus, projectList } from '../../../shared/projects.ts';

interface Props {
  tabs: readonly TabId[];
  lights: Lights;
  route: Route;
  live: readonly Meeting[];
  now: number;
  warning: BannerState | null;
  hideWarning: (key: string) => void;
  items: readonly Item[];
  /** Closed: no width at all, with a tab at the window's edge to open it. */
  collapsed: boolean;
  toggle: () => void;
}

export function Sidebar({ tabs, lights, route, live, now, warning, hideWarning, items, collapsed, toggle }: Props) {
  // The project on screen: the one shown, or the one holding the item or initiative shown.
  const focus = route.kind === 'tab' && route.tab === 'projects' && route.focus ? route.focus.replace(/^board:/, '') : null;
  const shownProject = focus ? (focus === 'loose' ? 'loose' : projectFocus(items, focus)) : null;
  return (
    <>
    {collapsed && (
      // Closed, the sidebar leaves a tab at the window's edge; in a meeting warning's colour when one is due.
      <button
        type="button"
        className={`sidebar-pull${warning ? ` notice-${warning.level}` : ''}`}
        aria-expanded={false}
        aria-label={warning ? `Open the sidebar: ${warning.meeting.title}` : 'Open the sidebar'}
        title={warning ? `${warning.meeting.title}: open the sidebar (⌘\\)` : 'Open the sidebar (⌘\\)'}
        onClick={toggle}
      >
        ›
      </button>
    )}
    <nav className={`sidebar${collapsed ? ' collapsed' : ''}`} aria-label="Tabs" aria-hidden={collapsed || undefined} inert={collapsed || undefined}>
      {/* The whole logo row closes the sidebar. */}
      <button type="button" className="brand" aria-expanded={true} aria-label="Close the sidebar" title="Close the sidebar (⌘\\)" onClick={toggle}>
        <img src="/icon.svg" alt="" width={28} height={28} />
        <span className="brand-name">Workbench</span>
        <span className="sidebar-toggle" aria-hidden="true">
          ‹
        </span>
      </button>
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
              {tab === 'projects' && <ProjectLinks projects={projectList(items).filter((p) => p.status === 'open')} shown={shownProject} />}
            </li>
          );
        })}
      </ul>
      <div className="test-line">{TEST_LINE}</div>
      <div className="sidebar-foot">
        <ServerButton now={now} />
        <button
          type="button"
          className={`icon-btn${route.kind === 'settings' ? ' current' : ''}`}
          title="Settings (⌘,)"
          aria-label="Settings"
          onClick={() => go({ kind: 'settings', section: 'tabs' })}
        >
          ⚙
        </button>
      </div>
    </nav>
    </>
  );
}

/** Each open project under the Projects tab, its icon (or a dot) beside it: press one to open it. */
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
            {p.setup?.icon ? <img className="tab-project-icon" src={projectIconUrl(p)} alt="" aria-hidden="true" width={16} height={16} /> : <span className="tab-project-dot" aria-hidden="true" />}
            <span className="tab-project-name">{p.title}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * A line of test text shown above the server status. Change it freely: it's there for trying out
 * the work queue, so each landed change shows in the page.
 */
const TEST_LINE = 'Test: work queue line 1';

/**
 * The server: how it stands, and the button that restarts it. Up how long, with a pip when its code
 * changed since it started (so it should be restarted); press it to restart, and the page reloads once
 * the new server answers.
 */
function ServerButton({ now }: { now: number }) {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [down, setDown] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const look = () =>
      api.serverStatus().then(
        (s) => live && (setStatus(s), setDown(false)),
        () => live && setDown(true),
      );
    void look();
    const t = window.setInterval(look, 15_000);
    window.addEventListener('focus', look);
    return () => {
      live = false;
      window.clearInterval(t);
      window.removeEventListener('focus', look);
    };
  }, []);
  const restart = async () => {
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
      window.alert('Workbench didn’t come back within a minute. Its log is server.log in its data folder (~/Library/Logs/Workbench under the LaunchAgent).');
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  const stale = !down && !busy && !!status?.stale;
  const broken = stale && !!status?.broken;
  const about = down ? 'The server isn’t answering.' : status ? statusTitle(status, now) : 'Workbench’s server.';
  const label = busy ? 'Restarting…' : down ? 'Server down' : broken ? 'Server: code broken' : stale ? 'Server: restart' : status ? `Server up ${span(now - Date.parse(status.startedAt))}` : 'Server';
  return (
    <button
      type="button"
      className={`server-status${stale ? ' is-stale' : ''}${broken ? ' is-broken' : ''}${down ? ' is-down' : ''}`}
      title={busy ? 'Restarting…' : broken ? about : `${about} Press to restart it.`}
      aria-label={`${label}. Restart Workbench`}
      disabled={busy || down}
      onClick={restart}
    >
      <span className="server-dot" aria-hidden="true" />
      <span className="server-label">{label}</span>
      <span className="server-power" aria-hidden="true">
        {busy ? '…' : '⏻'}
        {stale && <span className="server-pip" />}
      </span>
    </button>
  );
}
