import { emptySlackState, type SlackState } from '../../shared/slack.ts';
import type { Proposal } from '../../shared/proposals.ts';
import { emptyPlanState, type PlanState } from '../../shared/plan.ts';
import { TodayTags } from './today.tsx';
import type { WrapUp } from '../../shared/wrapup.ts';
import type { PrReview } from '../../shared/prReview.ts';
import { SlackView } from './views/SlackView.tsx';
import { emptyReviewState, type ReviewState } from '../../shared/reviews.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Health } from '../../shared/api.ts';
import type { CalendarState } from '../../shared/calendar.ts';
import { bannerState, occurrenceKey, type AlertState, type Meeting } from '../../shared/meetings.ts';
import { lightLevel, offLights, type Lights } from '../../shared/lights.ts';
import type { Settings } from '../../shared/settings.ts';
import { pathOf, type Item } from '../../shared/items.ts';
import type { JiraState } from '../../shared/jira.ts';
import type { Session } from '../../shared/agents.ts';
import { AgentsView } from './views/AgentsView.tsx';
import { AssistantView } from './views/AssistantView.tsx';
import { JiraTickets } from './jiraContext.ts';
import type { WorkItem } from '../../shared/workItems.ts';
import { TAB_LABELS, visibleTabs } from '../../shared/tabs.ts';
import { api, CLARIFICATIONS_EVENT, subscribe } from './api.ts';
import { QuickAdd } from './components/QuickAdd.tsx';
import { ShortcutsHelp } from './components/ShortcutsHelp.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { go, routeLabel, useRoute } from './route.ts';
import { shortcutList, useShortcuts } from './shortcuts.ts';
import { useNow } from './useNow.ts';
import { CalendarView } from './views/CalendarView.tsx';
import { ProjectsView } from './views/ProjectsView.tsx';
import { TasksView } from './views/TasksView.tsx';
import { Placeholder } from './views/Placeholder.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { WorkshopView } from './views/WorkshopView.tsx';
import { EnvironmentsView } from './views/EnvironmentsView.tsx';

export function App() {
  const route = useRoute();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [lights, setLights] = useState<Lights>(offLights);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [jira, setJira] = useState<JiraState | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [reviews, setReviews] = useState<ReviewState>(emptyReviewState());
  const [slack, setSlack] = useState<SlackState>(emptySlackState());
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [plan, setPlan] = useState<PlanState>(emptyPlanState());
  const [wrapups, setWrapUps] = useState<WrapUp[]>([]);
  const [prReviews, setPrReviews] = useState<PrReview[]>([]);
  const [quickAdd, setQuickAdd] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<CalendarState | null>(null);
  const [alerts, setAlerts] = useState<AlertState>({ dismissed: [], snoozed: {} });
  /** Meetings a pushed warning named that the calendar may not have (a test warning). */
  const [pushed, setPushed] = useState<Meeting[]>([]);
  /** Warnings this page hid as you acted on them (Join, ✕), before the server's answer arrives. */
  const [hidden, setHidden] = useState<string[]>([]);
  const now = useNow(1000);

  useEffect(() => {
    Promise.all([api.settings(), api.lights(), api.health(), api.workItems(), api.calendar(), api.alerts(), api.items(), api.jira(), api.sessions(), api.reviews(), api.slack(), api.proposals(), api.plan(), api.wrapups(), api.prReviews()])
      .then(([s, l, h, w, c, a, it, j, ss, rv, sl, pr, pl, wu, prr]) => {
        setWrapUps(wu);
        setPrReviews(prr);
        setSlack(sl);
        setProposals(pr);
        setPlan(pl);
        setSessions(ss);
        setReviews(rv);
        setJira(j);
        setItems(it);
        setCalendar(c);
        setAlerts(a);
        setWorkItems(w);
        setSettings(s);
        setLights(l);
        setHealth(h);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return subscribe((e) => {
      if (e.type === 'lights') setLights(e.lights);
      if (e.type === 'settings') setSettings(e.settings);
      if (e.type === 'workItems') setWorkItems(e.items);
      if (e.type === 'items') setItems(e.items);
      if (e.type === 'jira') setJira(e.jira);
      if (e.type === 'agents') setSessions(e.sessions);
      if (e.type === 'reviews') setReviews(e.reviews);
      if (e.type === 'slack') setSlack(e.slack);
      if (e.type === 'proposals') setProposals(e.proposals);
      if (e.type === 'plan') setPlan(e.plan);
      if (e.type === 'wrapups') setWrapUps(e.wrapups);
      if (e.type === 'prReviews') setPrReviews(e.reviews);
      if (e.type === 'calendar') setCalendar(e.calendar);
      if (e.type === 'alerts') setAlerts(e.alerts);
      // Passed on to whichever inspector shows that ticket.
      if (e.type === 'clarifications') window.dispatchEvent(new CustomEvent(CLARIFICATIONS_EVENT, { detail: e.ticket }));
      if (e.type === 'meetingWarning') {
        const m = e.warning.meeting;
        setPushed((p) => [...p.filter((x) => occurrenceKey(x) !== occurrenceKey(m) && Date.parse(x.end) > Date.now()), m]);
        setHidden((h) => h.filter((k) => !k.startsWith(occurrenceKey(m))));
      }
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

  const live = useMemo(() => (calendar?.kind === 'live' ? calendar.items : []), [calendar]);
  const banner = useMemo(() => {
    if (!settings) return null;
    const known = new Set(live.map(occurrenceKey));
    const meetings = [...live, ...pushed.filter((m) => !known.has(occurrenceKey(m)))];
    return bannerState(meetings, now, settings.meetings, { ...alerts, dismissed: [...alerts.dismissed, ...hidden] });
  }, [settings, live, pushed, now, alerts, hidden]);
  const hide = useCallback((key: string) => setHidden((h) => [...h, key]), []);


  const toggleHelp = useCallback(() => setHelp((h) => !h), []);
  const closeHelp = useCallback(() => setHelp(false), []);
  // The last thing you pressed that says what it is (data-context: an environment card, a work item,
  // an agent), so quick add can note it.
  const lastSpot = useRef<{ el: Element; label: string } | null>(null);
  useEffect(() => {
    const on = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.('[data-context]');
      const label = el?.getAttribute('data-context');
      if (el && label && !el.closest('.quick-add')) lastSpot.current = { el, label };
    };
    document.addEventListener('pointerdown', on, true);
    return () => document.removeEventListener('pointerdown', on, true);
  }, []);
  const [spot, setSpot] = useState<string | null>(null);
  const openQuickAdd = useCallback(() => {
    setHelp(false);
    // Only if it's still on the page.
    setSpot(lastSpot.current?.el.isConnected ? lastSpot.current.label : null);
    setQuickAdd(true);
  }, []);
  // The sidebar narrowed to a rail, kept between visits.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('workbench.sidebarCollapsed') === '1');
  const toggleSidebar = useCallback(
    () =>
      setCollapsed((c) => {
        localStorage.setItem('workbench.sidebarCollapsed', c ? '0' : '1');
        return !c;
      }),
    [],
  );
  useShortcuts(tabs, toggleHelp, closeHelp, openQuickAdd, toggleSidebar);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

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
    <JiraTickets.Provider value={jira?.tickets ?? {}}>
    <div className="app">
      <Sidebar tabs={tabs} lights={lights} route={route} launchd={health?.launchd ?? false} quickAdd={openQuickAdd} live={live} now={now} warning={banner} hideWarning={hide} items={items} collapsed={collapsed} toggle={toggleSidebar} />
      <TodayTags.Provider value={plan.tags ?? []}>
      <main className="main">
        {route.kind === 'tab' && route.tab === 'workshop' && <WorkshopView items={workItems} inbox={items.find((i) => i.kind === 'project' && i.status === 'open' && i.setup?.inbox) ?? null} />}
        {route.kind === 'tab' && route.tab === 'calendar' && calendar && <CalendarView calendar={calendar} />}
        {route.kind === 'tab' && route.tab === 'tasks' && <TasksView key={route.focus ?? ''} items={items} focus={route.focus} jira={jira} />}
        {route.kind === 'tab' && route.tab === 'projects' && <ProjectsView items={items} sessions={sessions} focus={route.focus} projectsDir={health?.projectsDir ?? null} repos={settings?.agents.repos ?? []} />}
        {route.kind === 'tab' && route.tab === 'agents' && settings && <AgentsView sessions={sessions} settings={settings} items={items} workItems={workItems} focus={route.focus} />}
        {route.kind === 'tab' && route.tab === 'assistant' && settings && <AssistantView sessions={sessions} reviews={reviews} settings={settings} items={items} proposals={proposals} plan={plan} wrapups={wrapups} prReviews={prReviews} focus={route.focus} />}
        {route.kind === 'tab' && route.tab === 'slack' && settings && <SlackView slack={slack} settings={settings} />}
        {route.kind === 'tab' && route.tab === 'environments' && <EnvironmentsView />}
        {route.kind === 'tab' && !['workshop', 'calendar', 'tasks', 'projects', 'agents', 'assistant', 'slack', 'environments'].includes(route.tab) && <Placeholder tab={route.tab} />}
        {route.kind === 'settings' && (
          <SettingsView section={route.section} settings={settings} save={save} lights={lights} health={health} jira={jira} />
        )}
      </main>
      </TodayTags.Provider>
      {help && <ShortcutsHelp shortcuts={shortcutList(tabs, TAB_LABELS)} close={closeHelp} />}
      {quickAdd && (() => {
        // Where you were: the page, the item open there, and the panel you last pressed.
        const focus = route.kind === 'tab' && route.focus ? items.find((i) => i.id === route.focus) : undefined;
        const trail = focus ? [...pathOf(items, focus.id), focus].map((i) => i.title).join(' → ') : null;
        const context = [routeLabel(route, TAB_LABELS), trail, spot].filter(Boolean).join(' · ') || null;
        const into = items.find((i) => i.kind === 'project' && i.status === 'open' && i.setup?.inbox)?.title ?? null;
        return <QuickAdd context={context} into={into} close={() => setQuickAdd(false)} added={(t, where) => setToast(`Added to ${where}: ${t}`)} />;
      })()}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
    </JiraTickets.Provider>
  );
}
