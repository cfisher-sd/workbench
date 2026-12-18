import { existsSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { Health } from '../../shared/api.ts';
import { staleSince, type ServerStatus } from '../../shared/serverStatus.ts';
import { appDir } from './paths.ts';
import { cleanSite, PROJECT_KEY, reviewTransition, startTransition, TICKET_KEY, ticketDefaults, ticketUrl } from '../../shared/jira.ts';
import { homeOf, suggestPlacements, type Suggestion } from '../../shared/jiraSort.ts';
import { defaultSetup, ICON_MAX, isDraft, isWorkItem, lifecycleOf, localDay, ownTickets, pathOf, projectOf, workItemsOf, type Item } from '../../shared/items.ts';
import type { TabSignal } from '../../shared/lights.ts';
import { isTabId } from '../../shared/tabs.ts';
import { chatPrompt, chatRules, chatTitle, defaultChatFolder, hasOwnChat, holdsWorktree, inPlaceRules, ownChat, prDraft, sessionPrompt, type ChatContext, type PullRequest, type Repo, type Session } from '../../shared/agents.ts';
import { jiraKeyOf, publishedArtifact } from '../../shared/artifacts.ts';
import { AgentError, AgentService, agentsSignal } from './agents.ts';
import { EnvStore, EnvStoreError } from './projectEnvs.ts';
import { environmentsFromRepo, type Environment } from '../../shared/projectEnvs.ts';
import { handleRpc } from './mcp.ts';
import { TicketNotes } from './ticketNotes.ts';
import { WorkQueue } from './workQueue.ts';
import { ticketStage } from '../../shared/work.ts';
import type { Lingering } from '../../shared/lingering.ts';
import { agentOnSwitch, leftNote, SWITCH_ANSWERS, switchNotice, type SwitchAgent } from '../../shared/branchSwitch.ts';
import { ProposalError, ProposalService } from './proposals.ts';
import { PlanError, PlanService } from './plan.ts';
import { WrapUpError, WrapUpService } from './wrapups.ts';
import { PrReviewError, PrReviewService } from './prReview.ts';
import { BackupService } from './backup.ts';
import { run } from './exec.ts';
import { Git, GitError, realPath } from './git.ts';
import { DROP_LIMIT, placeDrop } from './drops.ts';
import { EnvError, EnvironmentService } from './environments.ts';
import { openSolution, openUnity, type SolutionOpener, type UnityOpener } from './unity.ts';
import { GitHub } from './github.ts';
import { ReviewService } from './reviews.ts';
import { ClaudeBridge } from './claudeBridge.ts';
import { SlackService } from './slack.ts';
import { waitingOnYou, type SlackState } from '../../shared/slack.ts';
import { briefingPrompt, dailyDue, dayTitle } from '../../shared/assistant.ts';
import { repoSlug, reviewPrompt } from '../../shared/reviews.ts';
import { LocalTerminals } from './pty.ts';
import { HostTerminals } from './ptyClient.ts';
import type { Listener, Terminals } from './term.ts';
import fastifyWebsocket from '@fastify/websocket';
import { CalendarService, calendarGreen } from './calendar.ts';
import { Db } from './db.ts';
import { EventHub } from './events.ts';
import { flagsGreen, ItemError, ItemStore, tasksGreen } from './items.ts';
import { ATLASSIAN_TOKEN, JiraNotConfigured, JiraService } from './jira.ts';
import { GoogleAuth, googleRedirectUri } from './google.ts';
import { MeetingWatcher } from './meetingWatcher.ts';
import type { Notifier } from './notify.ts';
import type { SoundPlayer } from './sound.ts';
import { LightsService } from './lights.ts';
import { checkSecrets, type SecretStore } from './secrets.ts';
import { registerGuards } from './security.ts';
import { auditCleanup, factoryFolder, sessionDone, type CleanupAudit } from '../../shared/cleanup.ts';
import { envCleanup, type EnvCleanupAgent, type EnvCleanupCheck } from '../../shared/envCleanup.ts';
import { SettingsStore } from './settings.ts';

export const VERSION = '0.1.0';

export interface AppOptions {
  port: number;
  dataDir: string;
  /** The projects folder: projects, initiatives and threads as folders. Defaults to `projects` in the data folder. */
  projectsDir?: string;
  secrets: SecretStore;
  /** The built web bundle; a missing folder serves a page saying how to build it. */
  webDist: string;
  /** Started by the LaunchAgent, which restarts it when it exits with an error code. */
  launchd: boolean;
  /** Restarts the server (under the LaunchAgent by exiting; otherwise by starting its replacement): called by POST /api/restart after the answer is sent. */
  exit?: () => void;
  /** Whether the server code on disk loads, null if so (else why not): checked before a restart, and when it's stale. */
  checkCode?: () => Promise<string | null>;
  /** Workbench's own checkout (default: where it runs from), whose page is rebuilt when landed work changes it. */
  selfDir?: string;
  /** Rebuilds the page Workbench serves (default: npm run build in its checkout). Tests pass a fake. */
  buildWeb?: () => Promise<void>;
  logger?: boolean;
  /** Opens a folder in Finder. Tests pass a fake. */
  openFolder?: (dir: string) => Promise<void>;
  /**
   * Run sessions' terminals in the terminal host (its Unix socket, and a log for it), so they keep going
   * when Workbench restarts. Left out (tests), they run in this process and end with it.
   */
  ptyHost?: { socket: string; log?: string };
  /** Opens a Unity project in its editor. Tests pass a fake. */
  openUnity?: UnityOpener;
  /** Opens the server's solution in an IDE. Tests pass a fake. */
  openSolution?: SolutionOpener;
  /** Sends a macOS notification. Tests pass a fake. */
  notify?: Notifier;
  /** Plays an alert sound. Tests pass a fake. */
  play?: SoundPlayer;
  /** Talks to Google. Tests pass a fake. */
  fetchImpl?: typeof fetch;
  /** What runs as `claude` in a session's terminal. Tests pass a stand-in script. */
  claudeBin?: string;
  /** How long a checkout's files must be quiet before its server restarts for them (tests shorten it). */
  settleMs?: number;
  /** How long a checkout's HEAD must be still before a switch by hand counts (tests shorten it). */
  headSettleMs?: number;
  /** Where Claude Code keeps conversations (~/.claude/projects); tests use their own. */
  claudeProjects?: string;
  /** What runs sd-code-review: tests use a stand-in. */
  pythonBin?: string;
  /** What the Claude bridge (Slack) runs as `claude`: tests use a stand-in. */
  bridgeBin?: string;
  /** What runs as `gh`: tests use a stand-in. */
  ghBin?: string;
  /** Polls the calendar and watches for meetings. Off in tests, which drive them by hand. */
  background?: boolean;
}

export interface App {
  app: FastifyInstance;
  lights: LightsService;
  hub: EventHub;
  items: ItemStore;
  jira: JiraService;
  calendar: CalendarService;
  watcher: MeetingWatcher;
  google: GoogleAuth;
  db: Db;
  backups: BackupService;
  agents: AgentService;
  environments: EnvironmentService;
}

/** Test lights' keys and reason, so clearing them leaves real sources' alone. */
const TEST_KEY = 'test-';
const TEST_RED = 'Test: something critical';

export async function buildApp(opts: AppOptions): Promise<App> {
  // Logs leave out query strings: the Google callback's carries a sign-in code.
  const app = Fastify({
    logger: opts.logger ? { serializers: { req: (req) => ({ method: req.method, url: req.url.split('?')[0] }) } } : false,
  });
  registerGuards(app, opts.port);
  await app.register(fastifyWebsocket, { options: { maxPayload: 1024 * 1024 } });

  const hub = new EventHub();
  const db = Db.open(opts.dataDir);
  const backups = new BackupService({ db, dataDir: opts.dataDir });
  const settings = await SettingsStore.load(db);
  const lights = await LightsService.load(
    db,
    () => settings.get().lights,
    (l) => hub.publish({ type: 'lights', lights: l }),
  );
  // The Tasks light: due tasks, flagged tasks, and new tickets in the Jira inbox. Initiatives: flagged ones.
  let jira: JiraService | null = null;
  const updateTasksLight = () => {
    const inbox = (jira?.get().inbox ?? []).map((key) => ({ key: `jira:${key}`, text: `${key} is new from Jira` }));
    lights.setSignal('tasks', { green: [...tasksGreen(items.list(), new Date()), ...flagsGreen(items.list(), 'task'), ...inbox], red: null });
    lights.setSignal('projects', { green: flagsGreen(items.list(), 'initiative'), red: null });
  };
  // A project renamed, moved or dropped changes where its environments are read from; set once they're up.
  let onEnvs: () => void = () => undefined;
  // The work queues look again after items or agents change; set once they're up.
  let kickQueue: () => void = () => undefined;
  // A project's queue was switched or its environments changed: pages hear, and it looks again. Set once they're up.
  let queueChanged: () => void = () => undefined;
  const items = await ItemStore.load(db, opts.projectsDir ?? path.join(opts.dataDir, 'projects'), (list) => {
    hub.publish({ type: 'items', items: list });
    onEnvs();
    kickQueue();
    jira?.itemsChanged();
    updateTasksLight();
  });
  // Tickets linked straight on threads and initiatives, from before work items, become their work items.
  await items.ticketsToWork();
  // Frees checkouts whose agent is done; set once the agents are up (Jira can change before then).
  let freeDoneCheckouts: () => void = () => undefined;
  // Restarts a checkout's server when an agent takes it; set once the environments are up.
  let noticeClaims: (sessions: readonly Session[]) => void = () => undefined;
  // A checkout switched by hand (see shared/branchSwitch.ts): its prompt hears of sessions changing and
  // turns ending, and Workbench's own switches go through it. Set once the environments are up.
  let switchSessions: (sessions: readonly Session[]) => void = () => undefined;
  let switchTurnEnded: (s: Session) => void = () => undefined;
  let ownSwitch: <T>(dir: string, work: () => Promise<T>) => Promise<T> = (_dir, work) => work();
  let watchCheckouts: () => void = () => undefined;
  jira = new JiraService({
    db,
    settings: () => settings.get(),
    secrets: opts.secrets,
    items,
    fetchImpl: opts.fetchImpl,
    onChange: (state) => {
      hub.publish({ type: 'jira', jira: state });
      updateTasksLight();
      freeDoneCheckouts();
    },
  });
  await jira.load();
  const jiraSvc = jira;
  updateTasksLight();
  const google = new GoogleAuth({ secrets: opts.secrets, redirectUri: googleRedirectUri(opts.port), fetchImpl: opts.fetchImpl });
  const updateCalendarLight = () => lights.setSignal('calendar', { green: calendarGreen(calendar.live(), Date.now()), red: null });
  const calendar = CalendarService.google(
    google,
    () => settings.get(),
    (state) => {
      hub.publish({ type: 'calendar', calendar: state });
      updateCalendarLight();
    },
    opts.fetchImpl,
  );
  const watcher = new MeetingWatcher({
    db,
    meetings: () => calendar.live(),
    settings: () => settings.get().meetings,
    publishWarning: (warning) => hub.publish({ type: 'meetingWarning', warning }),
    publishAlerts: (alerts) => hub.publish({ type: 'alerts', alerts }),
    notify: opts.notify ?? (async () => {}),
    play: opts.play ?? (async () => {}),
  });
  await watcher.load();
  /** Agent sessions light the Agents tab; chats and review requests light Assistant. */
  function setAgentLights(sessions: readonly Session[]): void {
    lights.setSignal('agents', agentsSignal(sessions.filter((s) => s.kind === 'agent')));
    const chats = agentsSignal(sessions.filter((s) => s.kind === 'chat'));
    const asked = reviews.get().items.map((r) => ({ key: `review:${r.url}`, text: `Review requested: ${r.repo}#${r.number} ${r.title}` }));
    const proposed = proposals.get().flatMap((p) => (p.status === 'open' ? [{ key: `proposal:${p.id}`, text: `Proposed tasks: ${p.summary} (${p.rows.length})` }] : []));
    const p = plan?.get();
    const planned = p?.plan && p.finishedAt && !p.error && !p.running ? [{ key: `plan:${p.finishedAt}`, text: 'Your day plan is ready' }] : [];
    const wrapping = (wrapups?.get() ?? []).flatMap((w) => (w.status === 'open' ? [{ key: `wrapup:${w.id}`, text: `Wrap up: ${w.title}` }] : []));
    const reviewed = (prReviews?.get() ?? []).flatMap((r) => (r.run && r.run.status !== 'running' && r.run.endedAt && !r.submitted ? [{ key: `prreview:${r.id}:${r.run.endedAt}`, text: `Agent review ${r.run.status === 'done' ? 'finished' : 'stopped'}: ${r.repo}#${r.number}` }] : []));
    lights.setSignal('assistant', { red: chats.red, green: [...chats.green, ...asked, ...proposed, ...planned, ...wrapping, ...reviewed] });
  }
  const slackSignal = (s: SlackState) => ({
    red: null,
    green: waitingOnYou(s.items).map((i) => ({ key: `slack:${i.id}`, text: `${i.kind === 'dm' ? `DM from ${i.author}` : `${i.author} in ${i.channelName}`}: ${i.text.slice(0, 80)}` })),
  });
  const slack = new SlackService({
    db,
    bridge: new ClaudeBridge(opts.dataDir, opts.bridgeBin),
    settings: () => settings.get().slack,
    saveUserId: async (userId) => {
      const saved = await settings.save({ ...settings.get(), slack: { ...settings.get().slack, userId } });
      hub.publish({ type: 'settings', settings: saved });
    },
    onChange: (state) => {
      hub.publish({ type: 'slack', slack: state });
      lights.setSignal('slack', slackSignal(state));
    },
  });
  slack.load();
  lights.setSignal('slack', slackSignal(slack.get()));
  const github = new GitHub(undefined, opts.ghBin);
  const git = new Git();
  const reviews = new ReviewService({
    github,
    onChange: (state) => {
      hub.publish({ type: 'reviews', reviews: state });
      setAgentLights(agents.list());
    },
  });
  // Set once the services it plans from exist (below); the lights read it.
  let plan: PlanService | undefined;
  let wrapups: WrapUpService | undefined;
  let prReviews: PrReviewService | undefined;
  const proposals = new ProposalService({
    db,
    items,
    onChange: (list) => {
      hub.publish({ type: 'proposals', proposals: list });
      setAgentLights(agents.list());
    },
  });
  // What Workbench writes into work items' tickets on its own: clarifications and pull requests.
  const ticketNotes = new TicketNotes({
    db,
    jira: {
      configured: () => jiraSvc.configured(),
      commentDoc: (k, b) => jiraSvc.commentDoc(k, b),
      description: (k) => jiraSvc.description(k),
      setDescription: (k, d) => jiraSvc.setDescription(k, d),
    },
    onChange: (ticket) => hub.publish({ type: 'clarifications', ticket }),
    log: (msg, err) => app.log.warn({ err: (err as Error).message }, msg),
  });
  // A work item's pull request goes into its ticket's description (closed ones don't).
  const prsToTickets = (sessions: readonly Session[]) => {
    for (const s of sessions) if (s.kind === 'agent' && s.ticket && s.pr && s.pr.state !== 'CLOSED') void ticketNotes.addPr(s.ticket, s.pr);
  };
  let terms: Terminals = new LocalTerminals();
  if (opts.ptyHost) {
    const host = new HostTerminals(opts.ptyHost.socket, opts.ptyHost.log ?? null);
    try {
      await host.connect();
      terms = host;
    } catch (err) {
      // Agents still run, but end when Workbench does.
      app.log.error({ err }, 'Couldn’t reach the terminal host; terminals run in Workbench itself');
    }
  }
  const agents = new AgentService({
    db,
    dataDir: opts.dataDir,
    git,
    github,
    terms,
    port: opts.port,
    claudeBin: opts.claudeBin,
    claudeProjects: opts.claudeProjects,
    // A chat about a project, initiative or thread, in its folder: the rules for working there, as they are now.
    standing: (s) => {
      if (s.kind === 'agent' && s.inPlace) {
        const repo = settings.get().agents.repos.find((r) => r.id === s.repoId);
        return repo ? inPlaceRules(repo, s.branch) : null;
      }
      const item = chatInFolder(s);
      if (!item) return null;
      const home = chatItem(s)!.home;
      if (home === s.worktree) return chatRules(chatContext(item), home);
      const repo = settings.get().agents.repos.find((r) => realPath(r.path) === realPath(s.worktree));
      return chatRules(chatContext(item), home, { name: repo?.name ?? path.basename(s.worktree), path: s.worktree });
    },
    // An artifact published from a chat about a project, thread or initiative is recorded in its folder.
    toolUsed: (s, b) => {
      // Its Claude opened a pull request: look it up now, so it reaches the ticket without waiting.
      const command = (b.tool_input as { command?: unknown } | undefined)?.command;
      if (b.tool_name === 'Bash' && typeof command === 'string' && /\bgh\s+pr\s+create\b/.test(command) && s.kind === 'agent') {
        void agents.refreshPr(s.id).catch(() => undefined);
      }
      const found = publishedArtifact(b.tool_name, b.tool_response);
      const item = found && chatInFolder(s);
      if (found && item) {
        try {
          items.recordArtifact(item.id, found);
        } catch (err) {
          app.log.warn({ err }, 'Could not record an artifact');
        }
      }
    },
    settings: () => settings.get().agents,
    onChange: (sessions) => {
      hub.publish({ type: 'agents', sessions });
      setAgentLights(sessions);
      wrapMerged(sessions);
      prsToTickets(sessions);
      freeDoneCheckouts();
      noticeClaims(sessions);
      switchSessions(sessions);
      kickQueue();
    },
    // A turn's clarifications go to its ticket as one comment.
    turnEnded: (s) => {
      void ticketNotes.post(s.id);
      switchTurnEnded(s);
    },
    ownSwitch: (dir, work) => ownSwitch(dir, work),
  });
  agents.load();
  // Each project's environments, in its folder: Workbench's checkouts come from them.
  const envStore = new EnvStore({
    root: items.tree.root,
    projects: () => items.list(),
    agentsIn: (envId) => agents.list().flatMap((s) => (s.kind === 'agent' && s.repoId === envId ? [s.ticket ?? s.title] : [])),
  });
  settings.useRepos(() => envStore.repos());
  /** The checkouts may have changed (a project's environments.md, or a project renamed or dropped): pages hear. */
  function envsChanged(): void {
    if (!envStore.changed()) return;
    watchCheckouts();
    hub.publish({ type: 'settings', settings: settings.get() });
    queueChanged();
  }
  await moveReposIntoProjects();
  onEnvs = envsChanged;
  /**
   * Once: checkouts set up in Settings before environments become environments of the project their agents'
   * work is in (Workbench's own checkout, a project of its own), then leave Settings.
   */
  async function moveReposIntoProjects(): Promise<void> {
    const legacy = settings.legacyRepos();
    if (legacy.length === 0) return;
    const ownPath = realPath(process.cwd());
    const ownUrl = `http://localhost:${opts.port}`;
    const projectOfId = (id: string | null) => {
      const item = id ? items.list().find((i) => i.id === id) : undefined;
      return item ? projectOf(items.list(), item) : null;
    };
    const score = new Map<string, Map<string, number>>();
    for (const s of agents.list()) {
      const p = projectOfId(s.itemId);
      if (!p || s.kind !== 'agent') continue;
      const m = score.get(s.repoId) ?? new Map<string, number>();
      m.set(p.id, (m.get(p.id) ?? 0) + 1);
      score.set(s.repoId, m);
    }
    const best = (m: Map<string, number> | undefined) => [...(m ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const totals = new Map<string, number>();
    for (const m of score.values()) for (const [p, n] of m) totals.set(p, (totals.get(p) ?? 0) + n);
    const main = best(totals) ?? items.list().find((i) => i.kind === 'project' && i.status === 'open')?.id ?? null;
    const into = new Map<string, Environment[]>();
    for (const r of legacy) {
      const own = realPath(r.path) === ownPath;
      let projectId = best(score.get(r.id));
      if (!projectId && own) {
        const made = await items.add({ kind: 'project', title: 'Workbench' });
        await items.update(made.id, { setup: { tickets: 'none' } });
        projectId = made.id;
      }
      projectId ??= main;
      if (!projectId) projectId = (await items.add({ kind: 'project', title: r.name })).id;
      const envs = environmentsFromRepo(r as unknown as Record<string, unknown>, { ownPath: own ? r.path : undefined, ownUrl });
      into.set(projectId, [...(into.get(projectId) ?? []), ...envs]);
    }
    for (const [projectId, envs] of into) {
      const p = items.get(projectId);
      const was = envStore.of(projectId);
      const had = was.environments;
      const merged = [...had, ...envs.filter((e) => !had.some((h) => h.id === e.id))];
      envStore.write(p, merged, was.notes, was.queue);
      app.log.info(`Moved ${envs.map((e) => e.id).join(', ')} from Settings into ${p.title}’s environments`);
    }
    await settings.save({ ...settings.get(), agents: { ...settings.get().agents, repos: [] } });
  }
  /**
   * Why an agent working in a checkout is done with it, or null: its PR merged or closed, or its ticket in
   * QA (or done). Then the checkout is freed for the next agent (once its Claude is closed).
   */
  const doneWhy = (s: Session): string | null => {
    if (s.pr?.state === 'MERGED' || s.pr?.state === 'CLOSED') return `PR #${s.pr.number} is ${s.pr.state.toLowerCase()}`;
    const t = s.ticket ? jiraSvc.get().tickets[s.ticket] : undefined;
    if (t && !t.missing && (t.category === 'done' || ticketStage(t) === 'qa')) return `its ticket is in ${t.status}`;
    // A work item of its project's own, marked done.
    const w = !s.ticket && s.itemId ? items.list().find((i) => i.id === s.itemId) : undefined;
    if (w?.kind === 'task' && w.status === 'done') return 'its work item is done';
    return null;
  };
  // Freed when it *becomes* done while working there (an agent moved in on purpose to fix a ticket in QA
  // keeps it), at startup for any already done, or when another ticket asks (check-done). Owed until its
  // Claude closes.
  const lastWhy = new Map<string, string | null>();
  const owed = new Set<string>();
  const freeDone = (startup = false) => {
    for (const x of agents.list()) {
      if (x.kind !== 'agent' || !x.inPlace) {
        lastWhy.delete(x.id);
        owed.delete(x.id);
        continue;
      }
      const why = doneWhy(x);
      const before = lastWhy.get(x.id);
      lastWhy.set(x.id, why);
      if (!why) owed.delete(x.id);
      // A new reason (not done before, or the PR merging while it fixed a ticket already in QA).
      else if (startup || (before !== undefined && why !== before)) owed.add(x.id);
    }
    agents.releaseDone((x) => (owed.has(x.id) ? doneWhy(x) : null));
  };
  freeDoneCheckouts = () => freeDone();
  // Sessions whose pull request was already merged: only a merge seen from now on makes a wrap-up.
  const mergedSeen = new Set(agents.list().flatMap((s) => (s.pr?.state === 'MERGED' ? [s.id] : [])));
  function wrapMerged(sessions: readonly Session[]): void {
    for (const s of sessions) {
      if (s.kind !== 'agent' || s.pr?.state !== 'MERGED' || mergedSeen.has(s.id)) continue;
      mergedSeen.add(s.id);
      const item = s.itemId ? (items.list().find((i) => i.id === s.itemId) ?? null) : null;
      wrapups?.make('merged', item, s);
    }
  }
  setAgentLights(agents.list());
  // Anything left from before a restart: clarifications still to post, pull requests not on their ticket.
  void ticketNotes.post();
  prsToTickets(agents.list());
  let lightTimer: NodeJS.Timeout | null = null;
  let prTimer: NodeJS.Timeout | null = null;
  let dailyTimer: NodeJS.Timeout | null = null;
  if (opts.background) {
    calendar.start();
    watcher.start();
    jiraSvc.start();
    backups.start();
    // Edits made to the projects folder outside Workbench come in as they happen.
    items.watch(envsChanged);
    lightTimer = setInterval(() => {
      updateCalendarLight();
      updateTasksLight();
    }, 30_000);
    // Open pull requests are checked now and then, so a merge shows without opening the session.
    prTimer = setInterval(() => void agents.refreshOpenPrs().then(() => linkPrs(agents.list())), 10 * 60_000);
    reviews.start();
    slack.start();
    // The day's thread starts itself once a weekday morning, at the time set.
    dailyTimer = setInterval(() => void autoDaily().catch((err: Error) => app.log.warn({ err: err.message }, 'day thread')), 60_000);
  }
  app.addHook('onClose', async () => {
    calendar.stop();
    watcher.stop();
    jiraSvc.stop();
    backups.stop();
    if (lightTimer) clearInterval(lightTimer);
    if (prTimer) clearInterval(prTimer);
    if (dailyTimer) clearInterval(dailyTimer);
    reviews.stop();
    slack.stop();
    items.close();
  });
  const startedAt = new Date().toISOString();
  // The commit the server started on, for its status.
  const headCommit = async () => {
    const r = await run('git', ['rev-parse', '--short', 'HEAD'], { cwd: appDir(), timeoutMs: 5000 });
    return r.code === 0 ? r.stdout.trim() || null : null;
  };
  const startCommit = headCommit();
  let testCount = 0;

  app.addHook('onClose', async () => hub.closeAll());
  // Claude's terminals end (each saves its conversation), then the database closes: nothing writes after.
  // Environments: cube, cube2 and the like, running their server (in the terminal host too).
  const environments = new EnvironmentService({
    db,
    dataDir: opts.dataDir,
    git,
    terms,
    repos: () => settings.get().agents.repos,
    // Each agent's worktree, while it has one: an environment of its own, to run its server or tests in.
    worktrees: () => agents.list().flatMap((s) => (s.status === 'ready' && s.worktree && holdsWorktree(s, s.repoId, settings.get().agents.repos.find((r) => r.id === s.repoId)?.path) ? [{ id: s.id, name: s.ticket ?? s.title, path: s.worktree, repoId: s.repoId }] : [])),
    settleMs: opts.settleMs,
    headSettleMs: opts.headSettleMs,
  });
  // A restart for changes waits while the agent working in that checkout is mid-turn.
  environments.busy = (envId) => agents.list().some((s) => s.kind === 'agent' && s.inPlace && s.repoId === envId && s.terminal && s.activity === 'working');
  // An agent taking a checkout (started or moved there, ready): its server restarts on that agent's branch.
  const claims = new Map<string, string>();
  noticeClaims = (sessions) => {
    for (const s of sessions) {
      const holds = s.kind === 'agent' && s.inPlace && s.status === 'ready';
      if (!holds) {
        claims.delete(s.id);
        continue;
      }
      if (claims.get(s.id) === s.repoId) continue;
      claims.set(s.id, s.repoId);
      environments.schedule(s.repoId, `${s.ticket ?? s.title}’s agent took it`, { force: true });
    }
  };
  // Those holding a checkout already aren't new claims.
  for (const s of agents.list()) if (s.kind === 'agent' && s.inPlace && s.status === 'ready') claims.set(s.id, s.repoId);
  // A checkout switched by hand: the agent holding it, if it's now off its branch (shared/branchSwitch.ts).
  ownSwitch = (dir, work) => environments.ownSwitch(dir, work);
  const holderOf = (envId: string) => agents.list().find((s) => s.kind === 'agent' && s.inPlace && s.status === 'ready' && s.repoId === envId) ?? null;
  const parkedOn = (envId: string, branch: string) => agents.list().find((s) => s.kind === 'agent' && s.parked && s.status === 'ready' && s.repoId === envId && s.branch === branch) ?? null;
  const uncommitted = (dir: string) => git.git(dir, ['diff', 'HEAD', '--name-only'], 2 * 60_000).then((t) => t.split('\n').filter(Boolean), () => [] as string[]);
  environments.onSwitch = async (env, _from, to) => {
    let agent: SwitchAgent | null = null;
    const s = holderOf(env.id);
    if (s) {
      const name = s.ticket ?? s.title;
      const act = agentOnSwitch({ stays: env.agentBranch === 'current', branch: s.branch, to, claudeOpen: agents.running(s.id), activity: s.activity });
      if (act !== 'none') {
        const files = await uncommitted(env.path);
        if (act === 'warn') agent = { sessionId: s.id, name, outcome: 'busy', files };
        else {
          try {
            await agents.leave(s.id, leftNote(env.name, to, files));
            agent = { sessionId: s.id, name, outcome: act === 'release' ? 'released' : 'closed-and-released', files };
          } catch {
            // Its Claude wouldn't close: it's still there, so it's warned about instead.
            agent = { sessionId: s.id, name, outcome: 'busy', files };
          }
        }
      }
    }
    // The checkout is free (or just freed) and you switched onto a parked agent's branch: offer it back in.
    const back = !holderOf(env.id) ? parkedOn(env.id, to) : null;
    return { agent, moveBack: back ? { sessionId: back.id, name: back.ticket ?? back.title } : null };
  };
  environments.switchNoticed = (env, sw) => {
    const n = switchNotice(env.name, sw);
    void (opts.notify ?? (async () => {}))({ title: n.title, body: n.body || 'Its card on the Environments tab says more.' }).catch(() => undefined);
  };
  /** Park it, pressed for a busy agent: done once its turn ends (now, if it already has), while the checkout is still off its branch. */
  const parkWhenDone = async (envId: string): Promise<void> => {
    const sw = environments.switchOf(envId);
    const a = sw?.agent;
    if (!sw || a?.outcome !== 'park-when-done') return;
    const s = agents.list().find((x) => x.id === a.sessionId);
    if (!s || !s.inPlace || s.repoId !== envId) return;
    if (agents.running(s.id) && (s.activity === 'working' || s.activity === 'needs-you')) return;
    const env = settings.get().agents.repos.find((r) => r.id === envId);
    const on = (await git.git(s.worktree, ['branch', '--show-current']).catch(() => '')).trim();
    if (!env || on === s.branch) return;
    try {
      await agents.leave(s.id, leftNote(env.name, sw.to, a.files));
      environments.setSwitchAgent(envId, { ...a, outcome: 'closed-and-released' });
    } catch (err) {
      app.log.warn({ err }, 'Could not park an agent after a branch switch');
    }
  };
  switchTurnEnded = (s) => {
    if (s.kind === 'agent' && s.inPlace) void parkWhenDone(s.repoId);
  };
  switchSessions = (sessions) => environments.sessionsChanged((id) => sessions.some((x) => x.id === id && x.parked));
  watchCheckouts = () => environments.watchAll();
  watchCheckouts();
  app.addHook('onClose', async () => environments.close());
  // One handler for every terminal's end: a server run's, or a session's.
  terms.onExit((id, code) => (EnvironmentService.isTerm(id) ? environments.ended(id, code) : agents.ended(id, code)));
  // Terminals still running in the terminal host from before a restart are this Workbench's again.
  agents.adopt();
  // Only once the terminals still running are taken back: one whose Claude is open keeps its checkout.
  freeDone(true);
  environments.adopt();
  // The work queues, one per project: ready work items' agents, started as the environments they may use come free (shared/queue.ts).
  const queue = new WorkQueue({
    queues: () => envStore.queues(),
    items: () => items.list(),
    sessions: () => agents.list(),
    repos: () => settings.get().agents.repos,
    changes: async () => Object.fromEntries((await environments.list()).map((e) => [e.id, e.changes])),
    start: async (item, repoId, inPlace) => {
      const repo = agents.repo(repoId);
      await startAgentSession({ repoId, itemId: item.id, inPlace: inPlace ? repoId : undefined, dirs: !inPlace && repo.sparse ? repo.defaultDirs : undefined });
      // As a start from the page does: a To Do ticket moves to In Progress (failing that changes nothing else).
      const key = item.links.flatMap((l) => (l.type === 'jira' ? [l.key] : []))[0];
      if (key) await startTicket(key).catch((err: unknown) => app.log.warn({ err }, `The queue started ${key}, but it didn't move to In Progress`));
    },
    onChange: (state) => hub.publish({ type: 'queue', queue: state }),
    log: (msg, err) => app.log.warn({ err }, msg),
  });
  kickQueue = () => queue.kick();
  queueChanged = () => {
    hub.publish({ type: 'queue', queue: queue.get() });
    queue.kick();
  };
  app.addHook('onClose', async () => queue.close());
  app.addHook('onClose', async () => agents.shutdown());
  app.addHook('onClose', async () => db.close());

  app.get('/api/health', async (): Promise<Health> => ({
    projectsDir: items.tree.root,
    ok: true,
    version: VERSION,
    port: opts.port,
    dataDir: opts.dataDir,
    launchd: opts.launchd,
    startedAt,
  }));

  // The sidebar's server status: up since when, on which commit, and whether its code changed since.
  app.get('/api/server-status', async (): Promise<ServerStatus> => {
    const root = appDir();
    const files: { path: string; mtimeMs: number }[] = [];
    for (const dir of ['server/src', 'shared']) {
      const entries = await readdir(path.join(root, dir), { recursive: true }).catch(() => [] as string[]);
      for (const e of entries) {
        const rel = `${dir}/${e}`;
        if (!rel.endsWith('.ts')) continue;
        try {
          files.push({ path: rel, mtimeMs: statSync(path.join(root, rel)).mtimeMs });
        } catch {
          // Gone since the listing.
        }
      }
    }
    const stale = staleSince(files, Date.parse(startedAt));
    return { startedAt, commit: await startCommit, commitNow: await headCommit(), stale, broken: stale ? await codeLoadsAt(stale.at) : null };
  });
  // The last load check, for the code as of its newest change: checked again only once that changes.
  let checked: { at: string; result: Promise<string | null> } | null = null;
  const codeLoadsAt = (at: string): Promise<string | null> => {
    if (!opts.checkCode) return Promise.resolve(null);
    if (checked?.at !== at) checked = { at, result: opts.checkCode().catch(() => null) };
    return checked.result;
  };

  app.get('/api/settings', async () => settings.get());

  app.put('/api/settings', async (req) => {
    const saved = await settings.save(req.body);
    hub.publish({ type: 'settings', settings: saved });
    lights.changed();
    return saved;
  });

  app.get('/api/lights', async () => lights.current());

  app.post<{ Params: { tab: string } }>('/api/lights/:tab/ack', async (req, reply) => {
    if (!isTabId(req.params.tab)) {
      return reply.code(404).send({ error: 'No such tab' });
    }
    await lights.ack(req.params.tab);
    return lights.current();
  });

  // Settings → Lights' test buttons, until real sources light the tabs.
  app.post<{ Body: { tab?: unknown; level?: unknown } }>('/api/lights/test', async (req, reply) => {
    const { tab, level } = req.body ?? {};
    if (!isTabId(tab) || (level !== 'green' && level !== 'red')) {
      return reply.code(400).send({ error: 'Need a tab and a level of green or red' });
    }
    const s = lights.signal(tab);
    testCount += 1;
    const next: TabSignal =
      level === 'green'
        ? { ...s, green: [...s.green, { key: `${TEST_KEY}${Date.now()}-${testCount}`, text: `Test light ${testCount}` }] }
        : { ...s, red: TEST_RED };
    lights.setSignal(tab, next);
    return lights.current();
  });

  app.delete('/api/lights/test', async () => {
    for (const tab of Object.keys(lights.current())) {
      if (isTabId(tab)) {
        const s = lights.signal(tab);
        lights.setSignal(tab, { green: s.green.filter((g) => !g.key.startsWith(TEST_KEY)), red: s.red === TEST_RED ? null : s.red });
      }
    }
    return lights.current();
  });

  app.setErrorHandler(async (err, _req, reply) => {
    if (err instanceof ItemError || err instanceof AgentError || err instanceof ProposalError || err instanceof WrapUpError || err instanceof PrReviewError || err instanceof PlanError || err instanceof EnvError || err instanceof EnvStoreError || err instanceof GitError) {
      return reply.code(err.status).send({ error: err.message });
    }
    const e = err as { statusCode?: number; message?: string };
    return reply.code(e.statusCode ?? 500).send({ error: e.message ?? 'Server error' });
  });

  // ---------- calendar and meetings ----------
  app.get('/api/calendar', async () => calendar.get());
  app.post('/api/calendar/refresh', async () => {
    await calendar.refresh();
    return calendar.get();
  });

  app.get('/api/meetings/alerts', async () => watcher.alerts());
  app.post<{ Body: { key?: unknown } }>('/api/meetings/dismiss', async (req, reply) => {
    if (typeof req.body?.key !== 'string') return reply.code(400).send({ error: 'Need a warning key.' });
    try {
      await watcher.dismiss(req.body.key);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return watcher.alerts();
  });
  app.post<{ Body: { occurrence?: unknown; minutes?: unknown } }>('/api/meetings/snooze', async (req, reply) => {
    const { occurrence, minutes } = req.body ?? {};
    if (typeof occurrence !== 'string' || typeof minutes !== 'number') return reply.code(400).send({ error: 'Need an occurrence and minutes.' });
    try {
      await watcher.snooze(occurrence, Date.now() + minutes * 60_000);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return watcher.alerts();
  });
  app.post<{ Body: { occurrence?: unknown } }>('/api/meetings/join', async (req, reply) => {
    if (typeof req.body?.occurrence !== 'string') return reply.code(400).send({ error: 'Need an occurrence.' });
    try {
      await watcher.join(req.body.occurrence);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    return watcher.alerts();
  });
  app.post('/api/meetings/test-warning', async () => {
    await watcher.test();
    return { ok: true };
  });
  app.post<{ Body: { level?: unknown } }>('/api/meetings/test-sound', async (req, reply) => {
    const level = req.body?.level;
    if (level !== 'first' && level !== 'final') return reply.code(400).send({ error: 'Level must be first or final.' });
    const s = settings.get().meetings;
    await (opts.play ?? (async () => {}))(level === 'first' ? s.firstSound : s.finalSound, s.volume);
    return { ok: true };
  });

  // ---------- Google sign-in ----------
  app.get('/api/google/status', async () => google.status());
  app.post<{ Body: { fileText?: unknown } }>('/api/google/client', async (req, reply) => {
    if (typeof req.body?.fileText !== 'string') return reply.code(400).send({ error: 'Need the client file’s text.' });
    try {
      return await google.importClient(req.body.fileText);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.delete('/api/google/client', async () => {
    const s = await google.removeClient();
    void calendar.refresh();
    return s;
  });
  app.post('/api/google/signin', async (_req, reply) => {
    try {
      return { url: await google.startSignIn() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.post('/api/google/signout', async () => {
    const s = await google.signOut();
    void calendar.refresh();
    return s;
  });
  app.post('/api/google/test', async () => {
    await calendar.refresh();
    const c = calendar.get();
    if (c.error) return { ok: false, message: c.error };
    if (c.kind !== 'live') return { ok: false, message: 'Not signed in to Google yet.' };
    return { ok: true, message: `The Calendar API works: ${c.items.length} events from yesterday through next week${c.calendarName ? ` on ${c.calendarName}` : ''}.` };
  });
  // Google sends the browser here after consent. `state` ties it to a sign-in this server started, and
  // the code is useless without that sign-in's PKCE verifier.
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/oauth/google/callback', async (req, reply) => {
    void reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').type('text/html; charset=utf-8');
    try {
      await google.finishSignIn(req.query);
      void calendar.refresh();
      return reply.send(signInPage(true, 'Signed in to Google. Workbench can read your calendar now. You can close this tab.'));
    } catch (err) {
      return reply.code(400).send(signInPage(false, (err as Error).message));
    }
  });

  // ---------- initiatives and tasks ----------
  app.get('/api/items', async () => items.list());
  app.post<{ Body: Record<string, unknown> }>('/api/items', async (req) => items.add((req.body ?? {}) as never));
  app.get<{ Params: { id: string } }>('/api/projects/:id/environments', async (req) => envStore.of(req.params.id));
  app.put<{ Params: { id: string }; Body: { environments?: unknown; queue?: unknown } }>('/api/projects/:id/environments', async (req, reply) => {
    if (!Array.isArray(req.body?.environments)) return reply.code(400).send({ error: 'Need a list of environments.' });
    const saved = envStore.save(req.params.id, req.body.environments, typeof req.body.queue === 'boolean' ? req.body.queue : undefined);
    hub.publish({ type: 'settings', settings: settings.get() });
    queueChanged();
    return saved;
  });

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/items/:id', async (req) => {
    const b = req.body ?? {};
    const was = items.get(req.params.id).status;
    const updated = await items.update(req.params.id, {
      kind: b.kind as never,
      title: b.title as never,
      notes: b.notes as never,
      status: b.status as never,
      parentId: b.parentId as never,
      due: b.due as never,
      importance: b.importance as never,
      pinnedFirst: b.pinnedFirst as never,
      reached: b.reached as never,
      stage: b.stage as never,
      setup: b.setup as never,
    });
    // You marked it done: draft the follow-ups for its tickets and Slack threads.
    if (was === 'open' && updated.status === 'done') wrapups?.make('done', updated, sessionFor(updated));
    // A work item marked done frees the checkout its agent works in (once its Claude closes).
    if (was !== updated.status) freeDoneCheckouts();
    return updated;
  });
  // Define the work: a thread's (or initiative's) first work item, its ticket too in a Jira project, ready to go.
  app.post<{ Params: { id: string }; Body: { title?: unknown; brief?: unknown; ticket?: unknown } }>('/api/items/:id/define-work', async (req) => items.defineWork(req.params.id, req.body ?? {}));
  app.post<{ Params: { id: string }; Body: { beside?: unknown; after?: unknown } }>('/api/items/:id/place', async (req, reply) => {
    const { beside, after } = req.body ?? {};
    if (typeof beside !== 'string' || typeof after !== 'boolean') return reply.code(400).send({ error: 'Need beside (an item id) and after (true or false).' });
    await items.place(req.params.id, beside, after);
    return items.list();
  });
  app.post<{ Params: { id: string }; Body: { delta?: unknown } }>('/api/items/:id/move', async (req, reply) => {
    const delta = req.body?.delta;
    if (typeof delta !== 'number' || !Number.isInteger(delta)) return reply.code(400).send({ error: 'Need a whole-number delta.' });
    await items.move(req.params.id, delta);
    return items.list();
  });
  app.delete<{ Params: { id: string } }>('/api/items/:id', async (req) => {
    await items.remove(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/items/:id/links', async (req) => {
    const body = { ...(req.body ?? {}) };
    if (body.type === 'jira' && typeof body.key === 'string' && !body.url) {
      body.url = ticketUrl(settings.get().jira.site, body.key.toUpperCase());
    }
    const item = await items.addLink(req.params.id, body);
    // A ticket linked, or a ticket's web link pasted as an artifact: fetch it now to show its name.
    if (body.type === 'jira' || (body.type === 'url' && typeof body.url === 'string' && jiraKeyOf(body.url))) void jiraSvc.sync();
    return item;
  });
  app.post<{ Params: { id: string } }>('/api/items/:id/flag/clear', async (req) => items.clearFlag(req.params.id));
  // A file in a project's, initiative's or thread's folder, as text (only inside that folder).
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/items/:id/file', async (req, reply) => {
    const item = items.get(req.params.id);
    if (!item.path) return reply.code(400).send({ error: 'A task has no folder.' });
    const file = items.tree.readFile(item.path, req.query.path ?? '');
    if (!file) return reply.code(404).send({ error: 'No such file in its folder, or it’s too big to show.' });
    return file;
  });
  // A project's, initiative's or thread's simple tasks, in its folder's tasks.md.
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/items/:id/task-list', async (req, reply) => {
    const b = req.body ?? {};
    const line = b.line;
    const expect = b.expect;
    const placed = typeof line === 'number' && Number.isInteger(line) && line >= 0 && typeof expect === 'string';
    if (b.op === 'add' && typeof b.text === 'string') return items.editTaskList(req.params.id, { op: 'add', text: b.text });
    if (b.op === 'tick' && placed && typeof b.done === 'boolean') return items.editTaskList(req.params.id, { op: 'tick', line, expect, done: b.done });
    if (b.op === 'rename' && placed && typeof b.text === 'string') return items.editTaskList(req.params.id, { op: 'rename', line, expect, text: b.text });
    if (b.op === 'remove' && placed) return items.editTaskList(req.params.id, { op: 'remove', line, expect });
    return reply.code(400).send({ error: 'Say what to do: add (text), tick (line, expect, done), rename (line, expect, text) or remove (line, expect).' });
  });
  // A project's icon: the image its about.md names, from the top of its folder.
  app.get<{ Params: { id: string } }>('/api/items/:id/icon', async (req, reply) => {
    const item = items.get(req.params.id);
    const icon = item.kind === 'project' && item.path && item.setup?.icon ? items.tree.readIcon(item.path, item.setup.icon) : null;
    if (!icon) return reply.code(404).send({ error: 'It has no icon.' });
    // An SVG shown as an image runs no script, but opened on its own it could: never let it.
    return reply
      .header('Content-Type', icon.type)
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-cache')
      .send(icon.bytes);
  });
  // A new icon for a project: an image's bytes, as application/octet-stream, kept as icon.<ext> in its folder.
  app.post<{ Params: { id: string } }>('/api/items/:id/icon', { bodyLimit: ICON_MAX }, async (req, reply) => {
    const item = items.get(req.params.id);
    if (item.kind !== 'project' || !item.path) return reply.code(400).send({ error: 'Only a project has an icon.' });
    if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: 'Send the image’s bytes as application/octet-stream.' });
    if (req.body.length > ICON_MAX) return reply.code(413).send({ error: 'That image is too big for an icon (2 MB at most).' });
    const ext = imageType(req.body);
    if (!ext) return reply.code(400).send({ error: 'That isn’t a PNG, JPEG, GIF, WebP or SVG image.' });
    const name = items.tree.writeIcon(item.path, ext, req.body);
    return items.update(item.id, { setup: { ...(item.setup ?? defaultSetup()), icon: name } });
  });
  // A project back to the plain box: its icon file removed, and its about.md no longer naming one.
  app.delete<{ Params: { id: string } }>('/api/items/:id/icon', async (req, reply) => {
    const item = items.get(req.params.id);
    if (item.kind !== 'project' || !item.path) return reply.code(400).send({ error: 'Only a project has an icon.' });
    items.tree.removeIcons(item.path);
    const { icon: _gone, ...rest } = item.setup ?? defaultSetup();
    return items.update(item.id, { setup: rest });
  });
  // A project's, initiative's or thread's folder, opened in Finder.
  app.post<{ Params: { id: string } }>('/api/items/:id/reveal', async (req, reply) => {
    const item = items.get(req.params.id);
    if (!item.path) return reply.code(400).send({ error: 'A task has no folder.' });
    const dir = items.tree.abs(item.path);
    await (opts.openFolder ?? (async (d: string) => void (await run('open', [d]))))(dir);
    return { path: dir };
  });

  // ---------- Jira: a feed into initiatives and tasks ----------
  app.get('/api/jira', async () => jiraSvc.get());
  app.post('/api/jira/sync', async () => {
    await jiraSvc.sync();
    return jiraSvc.get();
  });
  app.put<{ Body: { site?: unknown; email?: unknown; token?: unknown } }>('/api/jira/credentials', async (req, reply) => {
    const { site, email, token } = req.body ?? {};
    const cleanedSite = cleanSite(site);
    if (!cleanedSite) return reply.code(400).send({ error: 'The site must look like https://yourcompany.atlassian.net.' });
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) return reply.code(400).send({ error: 'Enter the email you sign in to Jira with.' });
    if (token !== undefined && (typeof token !== 'string' || token.trim().length < 10)) return reply.code(400).send({ error: 'That doesn’t look like an API token.' });
    const saved = await settings.save({ ...settings.get(), jira: { ...settings.get().jira, site: cleanedSite, email: email.trim() } });
    hub.publish({ type: 'settings', settings: saved });
    if (typeof token === 'string') await opts.secrets.set(ATLASSIAN_TOKEN, token.trim());
    void jiraSvc.sync();
    return { ok: true, tokenSaved: (await opts.secrets.get(ATLASSIAN_TOKEN)) !== null };
  });
  app.get('/api/jira/credentials', async () => ({
    site: settings.get().jira.site,
    email: settings.get().jira.email,
    tokenSaved: (await opts.secrets.get(ATLASSIAN_TOKEN)) !== null,
  }));
  app.delete('/api/jira/credentials', async () => {
    await jiraSvc.disconnect();
    return { ok: true };
  });
  // Making a ticket from a task or initiative: what Jira lets the project make, a suggestion, then create.
  const jiraFail = (reply: FastifyReply, err: unknown) => reply.code(err instanceof JiraNotConfigured ? 400 : 502).send({ error: (err as Error).message });
  app.get<{ Querystring: { project?: string } }>('/api/jira/issue-types', async (req, reply) => {
    const project = (req.query.project ?? '').trim().toUpperCase();
    if (!PROJECT_KEY.test(project)) return reply.code(400).send({ error: 'A project key looks like SNAP.' });
    try {
      return await jiraSvc.issueTypes(project);
    } catch (err) {
      return jiraFail(reply, err);
    }
  });
  app.get<{ Params: { id: string } }>('/api/items/:id/jira-defaults', async (req) => {
    const item = items.get(req.params.id);
    return ticketDefaults([...pathOf(items.list(), item.id), item], jiraSvc.get().tickets);
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/items/:id/jira', async (req, reply) => {
    const item = items.get(req.params.id);
    const b = req.body ?? {};
    const project = typeof b.project === 'string' ? b.project.trim().toUpperCase() : '';
    const issueType = typeof b.issueType === 'string' ? b.issueType.trim() : '';
    const summary = typeof b.summary === 'string' ? b.summary.trim().replace(/\s+/g, ' ') : '';
    const parent = typeof b.parent === 'string' && b.parent.trim() ? b.parent.trim().toUpperCase() : null;
    if (!PROJECT_KEY.test(project)) return reply.code(400).send({ error: 'A project key looks like SNAP.' });
    if (!issueType || issueType.length > 60) return reply.code(400).send({ error: 'Pick an issue type.' });
    if (!summary || summary.length > 255) return reply.code(400).send({ error: 'A ticket needs a summary of at most 255 characters.' });
    if (parent !== null && !TICKET_KEY.test(parent)) return reply.code(400).send({ error: 'The parent must be a ticket key like SNAP-12.' });
    const description = typeof b.description === 'string' ? b.description.slice(0, 30_000) : '';
    let ticket;
    try {
      ticket = await jiraSvc.create({ project, issueType, summary, description, parent, assignToMe: b.assignToMe !== false });
    } catch (err) {
      return jiraFail(reply, err);
    }
    const linked = await items.addLink(item.id, { type: 'jira', key: ticket.key, url: ticket.url });
    return { ticket, item: linked };
  });
  app.post('/api/jira/test', async () => {
    try {
      return { ok: true, message: await jiraSvc.test() };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  });
  app.post<{ Body: { key?: unknown } }>('/api/jira/dismiss', async (req, reply) => {
    if (typeof req.body?.key !== 'string') return reply.code(400).send({ error: 'Need a ticket key.' });
    try {
      await jiraSvc.dismiss(req.body.key);
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
    return jiraSvc.get();
  });
  // Ingest: a ticket from the inbox becomes a task or initiative (its title follows Jira), or joins an item.
  app.post<{ Body: { key?: unknown; kind?: unknown; parentId?: unknown; itemId?: unknown } }>('/api/jira/ingest', async (req, reply) => {
    const { key, kind, parentId, itemId } = req.body ?? {};
    const ticket = typeof key === 'string' ? jiraSvc.get().tickets[key] : undefined;
    if (!ticket) return reply.code(404).send({ error: 'Workbench doesn’t know that ticket. Sync Jira and try again.' });
    const link = { type: 'jira' as const, key: ticket.key, url: ticket.url };
    if (typeof itemId === 'string') return items.addLink(itemId, link);
    if (kind !== 'task' && kind !== 'initiative') return reply.code(400).send({ error: 'Kind must be task or initiative.' });
    return items.add({ kind, title: ticket.summary, titleSource: ticket.key, parentId: typeof parentId === 'string' && parentId ? parentId : null, links: [link] });
  });

  // Auto-sort: apply the suggested homes for these inbox tickets (worked out again here, from the
  // current state, so a stale page can't file a ticket somewhere that no longer exists).
  app.post<{ Body: { keys?: unknown } }>('/api/jira/sort', async (req, reply) => {
    const keys = req.body?.keys;
    if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) return reply.code(400).send({ error: 'Need a list of ticket keys.' });
    const state = jiraSvc.get();
    const plan = new Map(suggestPlacements(state.inbox, state.tickets, items.list()).map((s) => [s.key, s]));
    const done = new Map<string, Item>();
    const linkFor = (key: string) => ({ type: 'jira' as const, key, url: state.tickets[key]?.url ?? ticketUrl(settings.get().jira.site, key) });
    const fromTicket = (key: string, kind: 'task' | 'initiative', parentId: string | null) => {
      const t = state.tickets[key]!;
      return items.add({ kind, title: t.summary, titleSource: key, parentId, links: [linkFor(key)] });
    };
    // The item a ticket lives on now, filing it first if it's in this plan.
    const itemFor = async (key: string, depth: number): Promise<Item> => {
      const home = homeOf(items.list(), key);
      if (home) return home;
      if (plan.has(key)) return apply(plan.get(key)!, depth + 1);
      return fromTicket(key, 'initiative', null);
    };
    const apply = async (s: Suggestion, depth = 0): Promise<Item> => {
      const already = done.get(s.key);
      if (already) return already;
      if (depth > 6) throw new Error(`Couldn’t place ${s.key}: its parents loop.`);
      const p = s.placement;
      let item: Item;
      if (p.type === 'task') item = await fromTicket(s.key, 'task', null);
      else if (p.type === 'initiative') item = await fromTicket(s.key, 'initiative', p.parentId);
      else if (p.type === 'under') item = await fromTicket(s.key, 'task', p.parentId);
      else if (p.type === 'join') item = await items.addLink(p.itemId, linkFor(s.key));
      else if (p.type === 'withTicket') item = await items.addLink((await itemFor(p.ticket, depth)).id, linkFor(s.key));
      else {
        const epic = await itemFor(p.epic, depth);
        item = epic.kind !== 'task' ? await fromTicket(s.key, 'task', epic.id) : await items.addLink(epic.id, linkFor(s.key));
      }
      done.set(s.key, item);
      return item;
    };
    const errors: string[] = [];
    for (const key of keys as string[]) {
      const s = plan.get(key);
      if (!s) {
        errors.push(`${key} isn’t in the inbox any more.`);
        continue;
      }
      try {
        // Each ticket, with any parent it brings along, is filed whole or not at all.
        await items.batch(() => apply(s));
      } catch (err) {
        errors.push(`${key}: ${(err as Error).message}`);
      }
    }
    return { filed: done.size, errors };
  });

  app.delete<{ Params: { id: string; linkId: string } }>('/api/items/:id/links/:linkId', async (req) => items.removeLink(req.params.id, req.params.linkId));
  // One of a thread's or initiative's artifacts (a record in its artifacts/), to the trash.
  app.post<{ Params: { id: string }; Body: { file?: unknown } }>('/api/items/:id/artifacts/remove', async (req, reply) => {
    const file = req.body?.file;
    if (typeof file !== 'string' || file.length > 400) return reply.code(400).send({ error: 'Which artifact?' });
    return items.removeArtifact(req.params.id, file);
  });

  // ---------- Agents: sessions in worktrees ----------
  /** A gone session's link comes off its item. Its pull request's link stays. */
  async function unlinkSession(id: string): Promise<void> {
    for (const item of items.list()) {
      const link = item.links.find((l) => l.type === 'session' && l.sessionId === id);
      if (link) await items.removeLink(item.id, link.id);
    }
  }
  /** A session's pull request goes on its task or initiative as a link, once. */
  async function linkPrs(list: readonly Session[]): Promise<void> {
    for (const s of list) {
      if (!s.pr || !s.itemId) continue;
      const item = items.list().find((i) => i.id === s.itemId);
      if (!item || item.links.some((l) => l.type === 'url' && l.url === s.pr!.url)) continue;
      try {
        await items.addLink(item.id, { type: 'url', url: s.pr.url, label: `PR #${s.pr.number}` });
      } catch {
        // Full of links: the PR still shows on the session.
      }
    }
  }
  app.get('/api/agents', async () => agents.list());
  // Each project's work queue: on or off, the environments it uses, failed and recent starts.
  app.get('/api/queue', async () => queue.get());
  // Switches a project's queue on or off, in its environments.md.
  app.put<{ Params: { projectId: string }; Body: { on?: unknown } }>('/api/queue/:projectId', async (req, reply) => {
    if (typeof req.body?.on !== 'boolean') return reply.code(400).send({ error: 'Say whether its queue is on.' });
    envStore.setQueue(req.params.projectId, req.body.on);
    queueChanged();
    return queue.get().projects[req.params.projectId];
  });
  // Look now (the page's Start queue, or a test), instead of waiting for the next look.
  app.post('/api/queue/run', async () => ({ started: await queue.tick() }));
  // A session for an initiative or task, or on its own. Its prompt is written here,
  // from the item's notes and linked tickets.
  type SessionBody = { inPlace?: unknown; repoId?: unknown; title?: unknown; ticket?: unknown; branch?: unknown; dirs?: unknown; itemId?: unknown; notes?: unknown };
  async function startAgentSession(b: SessionBody): Promise<Session> {
    if (typeof b.repoId !== 'string') throw new AgentError(400, 'Pick a repo.');
    const repo = agents.repo(b.repoId);
    const item = typeof b.itemId === 'string' ? items.get(b.itemId) : null;
    const title = (typeof b.title === 'string' && b.title.trim()) || item?.title || '';
    const tickets = (item?.links ?? []).flatMap((l) => (l.type === 'jira' ? [{ key: l.key, summary: jiraSvc.get().tickets[l.key]?.summary, url: l.url }] : []));
    const ticket = typeof b.ticket === 'string' ? b.ticket.toUpperCase() : (tickets[0]?.key ?? null);
    // A work item: one ticket of a thread (or initiative), so the session starts from what the thread knows.
    const thread = item?.kind === 'task' && item.parentId ? items.list().find((i) => i.id === item.parentId && (i.kind === 'thread' || i.kind === 'initiative')) : undefined;
    const others = thread
      ? workItemsOf(items.list(), thread.id)
          .filter((w) => w.id !== item!.id)
          .flatMap((w) => w.links.flatMap((l) => (l.type === 'jira' ? [`${l.key} (${w.title})`] : [])))
      : [];
    const threadNotes = thread
      ? [
          `This is one ticket of my Workbench ${thread.kind} “${thread.title}”${thread.path ? `, whose folder (${path.join(items.tree.root, thread.path)}) holds what exploring it produced: read its about.md and the notes there first` : ''}.`,
          thread.notes.trim() ? `What the ${thread.kind} is:\n${thread.notes.trim()}` : '',
          others.length > 0 ? `Its other tickets, each with a session of its own: ${others.join(', ')}. Keep to this one.` : '',
        ].filter(Boolean).join('\n\n')
      : '';
    const notes = [typeof b.notes === 'string' ? b.notes : '', item?.notes ?? '', threadNotes].filter((s) => s.trim()).join('\n\n');
    const links = [
      ...(item?.links ?? []).flatMap((l) => (l.type === 'url' ? [{ label: l.label, url: l.url }] : [])),
      // The thread's artifacts: its plans and pages, wherever they live.
      ...(thread?.artifacts ?? []).flatMap((a) => (a.url && !jiraKeyOf(a.url) ? [{ label: a.title, url: a.url }] : [])),
    ];
    // What Jira says about its tickets goes in the first prompt; a slow or failing Jira is skipped.
    const details = await jiraSvc.details([...new Set([...tickets.map((t) => t.key), ...(ticket ? [ticket] : [])])]).catch(() => []);
    if (ticket && !tickets.some((t) => t.key === ticket)) tickets.push({ key: ticket, summary: jiraSvc.get().tickets[ticket]?.summary, url: jiraSvc.get().tickets[ticket]?.url ?? null });
    const session = agents.create({
      repoId: repo.id,
      title,
      ticket,
      branch: typeof b.branch === 'string' ? b.branch : undefined,
      dirs: Array.isArray(b.dirs) ? (b.dirs as string[]) : undefined,
      itemId: item?.id ?? null,
      inPlace: typeof b.inPlace === 'string' && b.inPlace ? b.inPlace : null,
      prompt: (s) => sessionPrompt({ title: s.title, notes, tickets, details, links, repo: s.inPlace ? agents.repo(s.repoId) : repo, branch: s.branch, worktree: s.worktree, dirs: s.dirs, inPlace: s.inPlace, unattended: !!item && isWorkItem(items.list(), item) }),
    });
    if (item) await items.addLink(item.id, { type: 'session', sessionId: session.id });
    // A ready work item has started: it's in progress, and off the queue.
    if (item && item.stage === 'ready') await items.update(item.id, { stage: 'doing' });
    return session;
  }
  app.post<{ Body: SessionBody }>('/api/agents/sessions', async (req) => startAgentSession(req.body ?? {}));
  /**
   * A chat about a project, initiative or thread that ran in its folder follows that folder when it's
   * renamed or moved: before it starts again, it (and its conversation) moves to where the item is now.
   */
  const followFolder = (id: string): void => {
    const s = agents.get(id);
    const home = chatItem(s)?.home;
    const inProjects = s.worktree.startsWith(items.tree.root + path.sep);
    if (home && home !== s.worktree && inProjects && !existsSync(s.worktree)) agents.moveChat(s.id, home);
    // One running where the code is: its notes folder follows the item instead.
    else if (home && s.kind === 'chat' && s.dirs.length > 0 && !s.dirs.includes(home) && s.dirs.some((d) => d.startsWith(items.tree.root + path.sep) && !existsSync(d))) agents.setChatDirs(s.id, [home]);
  };
  app.post<{ Params: { id: string }; Body: { cols?: unknown; rows?: unknown } }>('/api/agents/sessions/:id/start', async (req) => {
    const { cols, rows } = req.body ?? {};
    followFolder(req.params.id);
    return agents.startTerminal(req.params.id, typeof cols === 'number' && typeof rows === 'number' ? { cols, rows } : undefined);
  });
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/interrupt', async (req) => {
    agents.interrupt(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/close', async (req) => {
    agents.closeTerminal(req.params.id);
    return { ok: true };
  });
  // Claude Code's hooks, from curl in the session's terminal, with that terminal's token.
  app.post<{ Params: { id: string; event: string } }>('/api/agents/hooks/:id/:event', async (req) => {
    const token = req.headers['x-workbench-token'];
    agents.hook(req.params.id, req.params.event, typeof token === 'string' ? token : '', req.body);
    return { ok: true };
  });
  /** A terminal over a WebSocket: the screen as it is, then live output; keystrokes and resizes back. */
  type TermSocket = { readyState: number; OPEN: number; send: (d: string) => void; close: (code?: number, reason?: string) => void; on: (ev: string, fn: (...a: never[]) => void) => void };
  function serveTerminal(socket: TermSocket, t: { attach: (l: Listener) => Promise<{ snapshot: string; detach: () => void } | null>; type: (d: string) => void; resize: (c: number, r: number) => void }): void {
    const send = (m: object) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
    };
    let attached: { detach: () => void } | null = null;
    let gone = false;
    socket.on('close', () => {
      gone = true;
      attached?.detach();
    });
    t.attach((e) => send(e.type === 'data' ? { t: 'data', d: e.data } : { t: 'exit', code: e.code }))
      .then((a) => {
        attached = a;
        if (gone) return a?.detach();
        if (!a) {
          send({ t: 'closed' });
          socket.close(1000);
          return;
        }
        send({ t: 'snapshot', d: a.snapshot });
      })
      .catch(() => socket.close(4404, 'Not found'));
    socket.on('message', (raw: Buffer) => {
      let m: { t?: unknown; d?: unknown; cols?: unknown; rows?: unknown };
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.t === 'in' && typeof m.d === 'string' && m.d.length <= 65536) t.type(m.d);
      if (m.t === 'resize' && typeof m.cols === 'number' && typeof m.rows === 'number') t.resize(m.cols, m.rows);
    });
  }
  // A file dropped or pasted onto the session's terminal: its bytes, named in ?name=. Answers the path to type.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: DROP_LIMIT }, (_req, body, done) => done(null, body));
  app.post<{ Params: { id: string }; Querystring: { name?: string } }>('/api/agents/sessions/:id/drop', async (req, reply) => {
    const s = agents.get(req.params.id);
    if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: 'Send the file’s bytes as application/octet-stream.' });
    return placeDrop({ git, dataDir: opts.dataDir, sessionId: s.id, worktree: s.worktree, name: req.query.name ?? '', bytes: req.body });
  });
  // The session's terminal.
  app.get<{ Params: { id: string } }>('/api/agents/sessions/:id/term', { websocket: true }, (socket, req) => {
    const id = req.params.id;
    serveTerminal(socket as unknown as TermSocket, { attach: (l) => agents.attach(id, l), type: (d) => agents.type(id, d), resize: (c, r) => agents.resize(id, c, r) });
  });
  app.post<{ Params: { id: string }; Body: { worktree?: unknown; branch?: unknown } }>('/api/agents/sessions/:id/remove', async (req) => {
    const { note } = await agents.remove(req.params.id, { worktree: req.body?.worktree === true, branch: req.body?.branch === true });
    await unlinkSession(req.params.id);
    return { ok: true, note };
  });
  // ---------- Environments: checkouts that run the server and Unity ----------
  app.get('/api/environments', async () => environments.list());
  app.post<{ Params: { id: string }; Body: { config?: unknown } }>('/api/environments/:id/server', async (req, reply) => {
    if (typeof req.body?.config !== 'string') return reply.code(400).send({ error: 'Which run configuration?' });
    return environments.start(req.params.id, req.body.config);
  });
  // A switch made by hand: answer its prompt (the server's Restart or Leave it, Park it, Switch back), or dismiss it.
  app.post<{ Params: { id: string }; Body: { answer?: unknown } }>('/api/environments/:id/switch', async (req, reply) => {
    const answer = req.body?.answer;
    if (typeof answer !== 'string' || !(SWITCH_ANSWERS as readonly string[]).includes(answer)) return reply.code(400).send({ error: `Answer one of ${SWITCH_ANSWERS.join(', ')}.` });
    const id = req.params.id;
    if (answer === 'switch-back') {
      await environments.switchBack(id);
      return { switched: null };
    }
    if (answer === 'park') {
      const sw = environments.switchOf(id);
      if (!sw?.agent || (sw.agent.outcome !== 'busy' && sw.agent.outcome !== 'park-when-done')) return reply.code(400).send({ error: 'No agent there is waiting to be parked.' });
      environments.setSwitchAgent(id, { ...sw.agent, outcome: 'park-when-done' });
      await parkWhenDone(id);
      return { switched: environments.switchOf(id) };
    }
    return { switched: environments.answerSwitch(id, answer as 'restart' | 'leave' | 'dismiss') };
  });
  app.post<{ Params: { id: string } }>('/api/environments/:id/server/stop', async (req) => {
    await environments.stop(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/environments/:id/rider', async (req) => ({ app: await (opts.openSolution ?? openSolution)(environments.solutionPath(req.params.id)) }));
  // Lingering changes in a checkout: listed in groups, looked at, thrown away (saved as a patch first), brought back.
  app.get<{ Params: { id: string } }>('/api/environments/:id/lingering', async (req): Promise<Lingering> => {
    const found = await environments.lingering(req.params.id);
    const h = agents.list().find((s) => s.kind === 'agent' && s.inPlace && s.repoId === req.params.id && s.status !== 'failed') ?? null;
    return { envId: req.params.id, ...found, holder: h ? { sessionId: h.id, itemId: h.itemId, label: h.ticket ?? h.title, done: doneWhy(h) } : null };
  });
  app.get<{ Params: { id: string }; Querystring: { file?: string } }>('/api/environments/:id/lingering/diff', async (req, reply) => {
    const file = req.query.file;
    if (typeof file !== 'string' || !file || file.length > 1000) return reply.code(400).send({ error: 'Which file?' });
    return { text: await environments.lingeringDiff(req.params.id, file) };
  });
  app.post<{ Params: { id: string }; Body: { files?: unknown } }>('/api/environments/:id/discard', async (req, reply) => {
    const files = req.body?.files;
    if (!Array.isArray(files) || !files.every((f) => typeof f === 'string')) return reply.code(400).send({ error: 'Which files?' });
    return environments.discard(req.params.id, files as string[]);
  });
  app.post<{ Params: { id: string }; Body: { name?: unknown } }>('/api/environments/:id/restore', async (req, reply) => {
    if (typeof req.body?.name !== 'string') return reply.code(400).send({ error: 'Which patch?' });
    await environments.restore(req.params.id, req.body.name);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/environments/:id/unity', async (req) => (opts.openUnity ?? openUnity)(environments.unityPath(req.params.id)));
  // A server run's output.
  app.post<{ Params: { id: string } }>('/api/environments/:id/tests', async (req) => environments.runTests(req.params.id));
  app.get<{ Params: { id: string } }>('/api/environments/:id/tests/output', async (req) => ({ text: environments.testOutput(req.params.id) }));
  app.post<{ Params: { id: string } }>('/api/environments/:id/tests/stop', async (req) => {
    environments.stopTests(req.params.id);
    return { ok: true };
  });
  app.get<{ Params: { id: string } }>('/api/environments/tests/:id/term', { websocket: true }, (socket, req) => {
    const id = req.params.id;
    serveTerminal(socket as unknown as TermSocket, { attach: (l) => environments.attachTests(id, l), type: (d) => environments.typeTests(id, d), resize: (c, r) => environments.resizeTests(id, c, r) });
  });
  app.get<{ Params: { id: string } }>('/api/environments/runs/:id/term', { websocket: true }, (socket, req) => {
    const id = req.params.id;
    serveTerminal(socket as unknown as TermSocket, { attach: (l) => environments.attach(id, l), type: (d) => environments.type(id, d), resize: (c, r) => environments.resize(id, c, r) });
  });
  // ---------- Wrap-ups: follow-ups in Jira and Slack once work is done ----------
  /** The newest agent session linked from an item, for its pull request. */
  function sessionFor(item: Item): Session | null {
    const ids = new Set(item.links.flatMap((l) => (l.type === 'session' ? [l.sessionId] : [])));
    return agents.list().filter((s) => s.kind === 'agent' && ids.has(s.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  }
  wrapups = new WrapUpService({
    db,
    items,
    tickets: () => jiraSvc.get().tickets,
    jira: { transition: (key, id) => jiraSvc.transition(key, id), comment: (key, text) => jiraSvc.comment(key, text) },
    slackReply: (channelId, threadTs, text) => slack.reply(channelId, threadTs, text),
    onChange: (list) => {
      hub.publish({ type: 'wrapups', wrapups: list });
      setAgentLights(agents.list());
    },
  });
  setAgentLights(agents.list());
  app.get('/api/wrapups', async () => wrapups!.get());
  app.post<{ Body: { itemId?: unknown; sessionId?: unknown } }>('/api/wrapups', async (req, reply) => {
    const b = req.body ?? {};
    const item = typeof b.itemId === 'string' ? items.get(b.itemId) : null;
    const session = typeof b.sessionId === 'string' ? agents.get(b.sessionId) : item ? sessionFor(item) : null;
    if (!item && !session) return reply.code(400).send({ error: 'Wrap up an item or a session.' });
    const w = wrapups!.make('manual', item ?? (session?.itemId ? (items.list().find((i) => i.id === session.itemId) ?? null) : null), session);
    if (!w) return reply.code(400).send({ error: 'Nothing to follow up: no open Jira ticket, Slack thread or open task.' });
    return w;
  });
  // Work starting on a ticket: a To Do ticket moves to In Progress (anything further along is left alone).
  app.post<{ Body: { key?: unknown } }>('/api/jira/start', async (req, reply) => {
    const key = typeof req.body?.key === 'string' ? req.body.key : '';
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return reply.code(400).send({ error: 'That isn’t a Jira key.' });
    const r = await startTicket(key);
    return r ?? reply.code(409).send({ error: `Jira has no move to In Progress for ${key} from where it is.` });
  });
  // A ticket's pull requests: searched for in each checkout's GitHub repo (by key in the title or branch),
  // plus its agent's, kept a couple of minutes so opening tickets doesn't keep asking GitHub.
  const ticketPrs = new Map<string, { at: number; prs: PullRequest[] }>();
  app.get<{ Querystring: { key?: string; fresh?: string } }>('/api/jira/prs', async (req, reply) => {
    const key = req.query.key ?? '';
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return reply.code(400).send({ error: 'That isn’t a Jira key.' });
    const hit = ticketPrs.get(key);
    if (hit && !req.query.fresh && Date.now() - hit.at < 120_000) return { prs: hit.prs, error: null };
    const now = new Date().toISOString();
    const found = new Map<string, PullRequest>();
    for (const s of agents.list()) if (s.ticket === key && s.pr) found.set(s.pr.url, s.pr);
    let error: string | null = null;
    // Checkouts of the same repo give the same answer: ask in one of each, by origin.
    const asked = new Set<string>();
    for (const repo of settings.get().agents.repos) {
      if (!existsSync(repo.path)) continue;
      const origin = await git.origin(repo.path).catch(() => repo.path);
      if (asked.has(origin)) continue;
      asked.add(origin);
      try {
        for (const pr of await github.forTicket(repo.path, key, now)) found.set(pr.url, pr);
      } catch (err) {
        error = (err as Error).message;
      }
    }
    // Open ones first, then newest.
    const rank = (p: PullRequest) => (p.state === 'OPEN' ? 0 : p.state === 'MERGED' ? 1 : 2);
    const prs = [...found.values()].sort((a, b) => rank(a) - rank(b) || b.number - a.number);
    if (!error) ticketPrs.set(key, { at: Date.now(), prs });
    // Its agent that hasn't seen its own PR (opened by hand, say) looks again.
    if (prs.length > 0) for (const s of agents.list()) if (s.kind === 'agent' && s.ticket === key && !s.pr) void agents.refreshPr(s.id).catch(() => undefined);
    // A work item's ticket: its pull requests go into its description.
    if (items.list().some((i) => i.kind === 'task' && i.links.some((l) => l.type === 'jira' && l.key === key))) {
      for (const pr of prs) if (pr.state !== 'CLOSED') void ticketNotes.addPr(key, pr);
    }
    return { prs, error };
  });
  app.get<{ Querystring: { key?: string } }>('/api/jira/clarifications', async (req, reply) => {
    const key = req.query.key ?? '';
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return reply.code(400).send({ error: 'That isn’t a Jira key.' });
    return ticketNotes.list(key);
  });
  app.get<{ Querystring: { key?: string } }>('/api/jira/transitions', async (req, reply) => {
    const key = req.query.key ?? '';
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return reply.code(400).send({ error: 'That isn’t a Jira key.' });
    return jiraSvc.transitions(key);
  });
  app.post<{ Params: { id: string }; Body: { key?: unknown; transitionId?: unknown; transitionName?: unknown; comment?: unknown } }>('/api/wrapups/:id/jira', async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.key !== 'string') return reply.code(400).send({ error: 'Which ticket?' });
    return wrapups!.jira(req.params.id, b.key, {
      transitionId: typeof b.transitionId === 'string' && b.transitionId ? b.transitionId : null,
      transitionName: typeof b.transitionName === 'string' ? b.transitionName.slice(0, 100) : null,
      comment: typeof b.comment === 'string' ? b.comment : '',
    });
  });
  app.post<{ Params: { id: string }; Body: { index?: unknown; text?: unknown } }>('/api/wrapups/:id/slack', async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.index !== 'number' || typeof b.text !== 'string') return reply.code(400).send({ error: 'Which thread, and what reply?' });
    return wrapups!.slack(req.params.id, b.index, b.text);
  });
  app.post<{ Params: { id: string } }>('/api/wrapups/:id/close-task', async (req) => wrapups!.closeTask(req.params.id));
  app.post<{ Params: { id: string } }>('/api/wrapups/:id/dismiss', async (req) => wrapups!.dismiss(req.params.id));

  // ---------- Assistant: plan my day ----------
  function todaysMeetings(now: Date) {
    const cal = calendar.get();
    const today = localDay(now);
    return {
      calendarLive: cal.kind === 'live',
      meetings: cal.kind === 'live' ? cal.items.filter((m) => localDay(new Date(m.start)) === today || (m.allDay && m.start.slice(0, 10) <= today && m.end.slice(0, 10) > today)) : [],
    };
  }
  plan = new PlanService({
    db,
    bridge: new ClaudeBridge(opts.dataDir, opts.bridgeBin),
    model: () => settings.get().agents.planModel,
    freshen: async () => {
      const sl = settings.get().slack;
      const stale = !slack.get().fetchedAt || Date.now() - Date.parse(slack.get().fetchedAt!) > 15 * 60_000;
      await Promise.all([reviews.refresh(), sl.enabled && stale ? slack.refresh() : Promise.resolve()]);
    },
    input: (now) => {
      const jira = jiraSvc.get();
      return {
        now,
        ...todaysMeetings(now),
        items: items.list(),
        tickets: Object.values(jira.tickets).filter((t) => t.mine && t.category !== 'done' && !t.missing),
        inbox: jira.inbox,
        sessions: agents.list(),
        reviews: reviews.get().items,
        slack: settings.get().slack.enabled ? waitingOnYou(slack.get().items) : null,
      };
    },
    propose: async (summary, tasks) => (await proposals.propose({ id: null, title: 'your day plan' }, summary, tasks, { lenient: true })).id,
    onChange: (state) => {
      hub.publish({ type: 'plan', plan: state });
      setAgentLights(agents.list());
    },
  });
  app.get('/api/assistant/plan', async () => plan!.get());
  // Starts it and answers at once; the plan arrives on the events stream.
  app.post('/api/assistant/plan', async () => {
    void plan!.run();
    return plan!.get();
  });
  // Tag something for today, or untag it.
  app.post<{ Body: { ref?: unknown } }>('/api/today', async (req) => plan!.tag(typeof req.body?.ref === 'string' ? req.body.ref.slice(0, 600) : ''));
  app.post<{ Body: { ref?: unknown } }>('/api/today/remove', async (req) => plan!.untag(typeof req.body?.ref === 'string' ? req.body.ref : ''));
  app.post<{ Body: { ref?: unknown; mark?: unknown } }>('/api/assistant/plan/mark', async (req, reply) => {
    const ref = typeof req.body?.ref === 'string' ? req.body.ref : '';
    const mark = req.body?.mark;
    if (mark !== 'done' && mark !== 'ignored' && mark !== null) return reply.code(400).send({ error: 'Done, ignored or null?' });
    if (!plan!.mark(ref, mark)) return reply.code(404).send({ error: 'That isn’t on the plan any more.' });
    return plan!.get();
  });

  // ---------- Assistant: the day's thread and review requests ----------
  /** Today's thread, started with a briefing if there isn't one yet. */
  function startDay(now = new Date()): Session {
    const today = localDay(now);
    const existing = agents.list().find((s) => s.day === today);
    if (existing) return existing;
    const all = items.list();
    const jira = jiraSvc.get();
    const folder = defaultChatFolder(settings.get().agents) || os.homedir();
    const prompt = briefingPrompt(
      {
        now,
        ...todaysMeetings(now),
        due: all.filter((i) => i.kind === 'task' && i.status === 'open' && i.due !== null && i.due <= today),
        flagged: all.filter((i) => i.status === 'open' && i.flag !== null),
        inbox: jira.inbox.flatMap((k) => (jira.tickets[k] ? [jira.tickets[k]] : [])),
        sessions: agents.list(),
        reviews: reviews.get().items,
        slack: settings.get().slack.enabled ? waitingOnYou(slack.get().items) : null,
      },
      folder,
    );
    return agents.createChat({ title: dayTitle(now), folder, itemId: null, prompt, day: today });
  }
  /** Once a weekday, at the time set: removing the day's thread doesn't bring it back the same day. */
  async function autoDaily(now = new Date()): Promise<void> {
    if (!dailyDue(now, settings.get().agents)) return;
    const today = localDay(now);
    const doc = (db.getDoc('assistant') ?? {}) as { lastAuto?: string };
    if (doc.lastAuto === today) return;
    if (!agents.list().some((s) => s.day === today)) {
      // Fresher review requests and Slack for the briefing; a failure leaves the last list.
      await Promise.all([reviews.refresh(), settings.get().slack.enabled ? slack.refresh() : Promise.resolve()]);
      startDay(now);
    }
    db.setDoc('assistant', { ...doc, lastAuto: today });
  }
  app.post('/api/assistant/today', async () => startDay());
  // ---------- Proposed tasks, and the Workbench connector sessions use to make them ----------
  app.get('/api/proposals', async () => proposals.get());
  app.post<{ Params: { id: string }; Body: { rows?: unknown } }>('/api/proposals/:id/apply', async (req, reply) => {
    const rows = req.body?.rows;
    if (!Array.isArray(rows)) return reply.code(400).send({ error: 'Say which rows to add.' });
    const picks = rows.flatMap((r) => {
      const o = (r ?? {}) as { id?: unknown; title?: unknown };
      return typeof o.id === 'string' ? [{ id: o.id, title: typeof o.title === 'string' ? o.title : undefined }] : [];
    });
    return proposals.apply(req.params.id, picks);
  });
  app.post<{ Params: { id: string } }>('/api/proposals/:id/dismiss', async (req) => proposals.dismiss(req.params.id));
  const buildWeb =
    opts.buildWeb ??
    (async () => {
      const r = await run('npm', ['run', 'build'], { cwd: appDir(), timeoutMs: 5 * 60_000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').slice(-3).join(' '));
    });
  const realpathOr = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  /** A work item's agent in a worktree whose factory lands its own work: its repo and item, else null. */
  const landsItself = (s: Session): { repo: Repo; item: Item } | null => {
    if (s.kind !== 'agent' || s.inPlace || s.parked || s.status !== 'ready' || !s.itemId) return null;
    const repo = settings.get().agents.repos.find((r) => r.id === s.repoId);
    const item = items.list().find((i) => i.id === s.itemId);
    return repo?.land && item && item.status === 'open' && isWorkItem(items.list(), item) ? { repo, item } : null;
  };
  /**
   * finish_work: the agent says its work is landed. If its branch holds nothing origin's base lacks and
   * nothing is left uncommitted, its work item is done, the checkout it came from catches up (when it's on
   * the base and git can fast-forward it without touching anyone's edits), and just after this answers,
   * its Claude closes and its worktree and branch go.
   */
  async function finishWork(s: Session): Promise<string> {
    const at = landsItself(s);
    if (!at) throw new Error('Only a work item’s agent, in a worktree whose work lands by itself, finishes this way.');
    const { repo, item } = at;
    await git.git(s.worktree, ['fetch', 'origin', repo.base], 5 * 60_000);
    const c = await agents.changes(s.id);
    const left = c.uncommitted;
    if (c.ahead > 0 || left > 0) {
      const why = [c.ahead > 0 ? `${c.ahead} commit${c.ahead === 1 ? ' is' : 's are'} on your branch but not on ${c.base}` : '', left > 0 ? `${left} uncommitted change${left === 1 ? '' : 's'}` : ''].filter(Boolean).join(', and ');
      throw new Error(`Not landed yet: ${why}. Commit, rebase on ${c.base}, run the tests, push to ${repo.base}, then call finish_work again.`);
    }
    await items.update(item.id, { status: 'done' });
    let caughtUp = '';
    const on = (await git.git(repo.path, ['branch', '--show-current']).catch(() => '')).trim();
    if (on === repo.base) {
      const before = (await git.git(repo.path, ['rev-parse', 'HEAD']).catch(() => '')).trim();
      const r = await git.git(repo.path, ['merge', '--ff-only', '--quiet', `origin/${repo.base}`]).then(() => true, () => false);
      caughtUp = r ? ` My ${repo.name} checkout is caught up with it.` : ` My ${repo.name} checkout couldn’t fast-forward to it (it has commits or edits in the way), so it’ll catch up when I pull.`;
      // Workbench's own checkout: the page it serves is built, so landed page code needs a build to show.
      if (r && before && realpathOr(repo.path) === realpathOr(opts.selfDir ?? appDir())) {
        const changed = (await git.git(repo.path, ['diff', '--name-only', before, 'HEAD', '--', 'web', 'shared']).catch(() => '')).trim();
        if (changed) {
          caughtUp += ' Its page is being rebuilt; reload to see it.';
          void buildWeb().catch((err: unknown) => app.log.warn({ err }, 'Couldn’t rebuild the page after landed work'));
        }
      }
    }
    setTimeout(() => {
      agents.finish(s.id).catch((err: unknown) => app.log.warn({ err }, `Couldn’t close “${s.title}” after it finished`));
    }, 1500).unref?.();
    return `Done: “${item.title}” is marked done.${caughtUp} This session closes and its worktree goes in a moment; there’s nothing more to do.`;
  }
  // One JSON-RPC message from a session's connector (mcpShim.ts); only with that session's token.
  app.post<{ Params: { sessionId: string } }>('/api/mcp/:sessionId', async (req, reply) => {
    const token = req.headers['x-workbench-token'];
    const session = agents.authorize(req.params.sessionId, typeof token === 'string' ? token : '');
    const answer = await handleRpc(req.body, session, {
      items: () => items.list(),
      propose: (s, summary, tasks) => proposals.propose(s, summary, tasks),
      repos: () => settings.get().agents.repos.filter((r) => r.hostsWorktrees).map((r) => ({ id: r.id, name: r.name })),
      startAgent: (i) => startAgentSession({ repoId: i.repoId, itemId: i.itemId ?? undefined, title: i.title || undefined, notes: i.instructions }),
      addItem: (i) => items.add({ kind: 'thread', title: i.title, parentId: i.parentId, notes: i.notes }),
      recordClarification: (s, q) => void ticketNotes.record(s.id, s.ticket!, q),
      inFolder: (s) => chatInFolder(s) !== null,
      canFinish: (s) => landsItself(s) !== null,
      finishWork: (s) => finishWork(s),
      workHome: (s) => {
        const at = chatInFolder(s);
        return at && (at.kind === 'thread' || at.kind === 'initiative' || at.kind === 'project') && at.status === 'open' ? { id: at.id, title: at.title, kind: at.kind } : null;
      },
      addWorkItem: async (homeId, { parentId, title, brief }) => {
        const on = inScope(homeId, parentId ?? homeId);
        if (on.kind !== 'thread' && on.kind !== 'initiative') throw new Error('A work item goes on a thread or initiative: give its parentId (from find_items or add_item).');
        if (on.status !== 'open') throw new Error(`“${on.title}” is closed.`);
        const w = await items.add({ kind: 'task', title, parentId: on.id, notes: brief, workItem: true });
        // Its Work stage opens with its first work item.
        if (lifecycleOf(on) === 'exploration') await items.update(on.id, { reached: 'execution' }).catch(() => undefined);
        return { ...workInfo(w), on: on.title };
      },
      updateWorkItem: async (homeId, id, patch) => workInfo(await items.update(ownWork(homeId, id).id, { title: patch.title || undefined, notes: patch.brief })),
      createTicket: async (homeId, id, input) => {
        const w = ownWork(homeId, id);
        if (!isDraft(items.list(), w)) throw new Error(w.links.some((l) => l.type === 'jira') ? 'It already has its ticket.' : 'Its project tracks its own work: it needs no ticket.');
        const d = ticketDefaults([...pathOf(items.list(), w.id), w], jiraSvc.get().tickets);
        const project = (input.project ?? d.project ?? '').toUpperCase();
        if (!PROJECT_KEY.test(project)) throw new Error('Which Jira project? Ask the user and pass project, like SNAP.');
        const parent = input.parent ? input.parent.toUpperCase() : d.parent;
        if (parent && !TICKET_KEY.test(parent)) throw new Error('The parent must be a ticket key like SNAP-12.');
        const ticket = await jiraSvc.create({ project, issueType: input.issueType || d.issueType, summary: w.title.slice(0, 255), description: w.notes, parent, assignToMe: true });
        await items.addLink(w.id, { type: 'jira', key: ticket.key, url: ticket.url });
        return { key: ticket.key, url: ticket.url };
      },
      updateItem: async (homeId, id, patch) => {
        const it = inScope(homeId, id);
        if (it.kind !== 'thread' && it.kind !== 'initiative') throw new Error('update_item changes a thread or initiative; a work item changes with update_work_item.');
        const u = await items.update(it.id, { title: patch.title || undefined, notes: patch.description });
        return { id: u.id, title: u.title };
      },
      markReady: async (homeId, id) => workInfo(await items.update(ownWork(homeId, id).id, { stage: 'ready' })),
    });
    return answer ? answer : reply.code(204).send();
  });
  // ---------- Slack, through the Claude bridge ----------
  app.get('/api/slack', async () => slack.get());
  app.post('/api/slack/refresh', async () => {
    await slack.refresh();
    return slack.get();
  });
  app.post<{ Params: { id: string }; Body: { done?: unknown } }>('/api/slack/items/:id/done', async (req, reply) => {
    try {
      return slack.setDone(req.params.id, req.body?.done !== false);
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  });
  app.post('/api/slack/test', async () => {
    try {
      return { ok: true, message: await slack.test() };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  });
  app.get('/api/reviews', async () => reviews.get());
  app.post('/api/reviews/refresh', async () => {
    await reviews.refresh();
    return reviews.get();
  });
  // A chat about one review request, in a checkout of its repo when you have one.
  app.post<{ Body: { url?: unknown } }>('/api/reviews/chat', async (req, reply) => {
    const r = reviews.get().items.find((x) => x.url === req.body?.url);
    if (!r) return reply.code(404).send({ error: 'That isn’t one of your review requests. Refresh the list.' });
    const open = agents.list().find((s) => s.kind === 'chat' && s.pr?.url === r.url);
    if (open) return open;
    const folder = (await repoBySlug(r.repo, false))?.path ?? null;
    return agents.createChat({
      title: `Review #${r.number}: ${r.title}`.slice(0, 200),
      folder: folder ?? defaultChatFolder(settings.get().agents) ?? os.homedir(),
      itemId: null,
      prompt: reviewPrompt(r, folder !== null),
      pr: { number: r.number, url: r.url, title: r.title, state: 'OPEN', draft: r.draft, checkedAt: new Date().toISOString() },
    });
  });

  /** Your repo whose origin is owner/name on GitHub; with `worktrees`, only one that makes worktrees. */
  async function repoBySlug(slug: string, worktrees: boolean): Promise<Repo | null> {
    for (const repo of settings.get().agents.repos) {
      if (worktrees && !repo.hostsWorktrees) continue;
      const remote = await git.git(repo.path, ['remote', 'get-url', 'origin']).catch(() => '');
      if (repoSlug(remote)?.toLowerCase() === slug.toLowerCase()) return repo;
    }
    return null;
  }

  // ---------- Local pull-request reviews: sd-code-review in a worktree, drafts, one GitHub review ----------
  prReviews = new PrReviewService({
    db,
    dataDir: opts.dataDir,
    git,
    github,
    repoFor: (slug) => repoBySlug(slug, true),
    onChange: (list) => {
      hub.publish({ type: 'prReviews', reviews: list });
      setAgentLights(agents.list());
    },
    python: opts.pythonBin,
  });
  app.addHook('onClose', async () => prReviews!.shutdown());
  const reviewRepo = (id: string) => settings.get().agents.repos.find((r) => r.id === prReviews!.find(id).repoId) ?? null;
  app.get('/api/prreviews', async () => prReviews!.get());
  app.post<{ Body: { url?: unknown } }>('/api/prreviews', async (req, reply) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(url);
    if (!m) return reply.code(400).send({ error: 'That isn’t a GitHub pull request link.' });
    return prReviews!.start(m[1]!, url);
  });
  app.post<{ Params: { id: string }; Body: { flags?: unknown } }>('/api/prreviews/:id/run', async (req, reply) => {
    const repo = reviewRepo(req.params.id);
    if (!repo) return reply.code(400).send({ error: 'Its checkout is no longer in any project’s environments.' });
    const flags = Array.isArray(req.body?.flags) ? req.body.flags.filter((f): f is string => typeof f === 'string') : [];
    return prReviews!.run(req.params.id, flags, repo);
  });
  app.post<{ Params: { id: string } }>('/api/prreviews/:id/stop', async (req) => {
    prReviews!.stop(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { path?: unknown; line?: unknown; body?: unknown } }>('/api/prreviews/:id/drafts', async (req) => prReviews!.addDraft(req.params.id, req.body ?? {}));
  app.put<{ Params: { id: string; draft: string }; Body: { body?: unknown; include?: unknown } }>('/api/prreviews/:id/drafts/:draft', async (req) => prReviews!.editDraft(req.params.id, req.params.draft, req.body ?? {}));
  app.delete<{ Params: { id: string; draft: string } }>('/api/prreviews/:id/drafts/:draft', async (req) => prReviews!.deleteDraft(req.params.id, req.params.draft));
  app.post<{ Params: { id: string }; Body: { event?: unknown; body?: unknown } }>('/api/prreviews/:id/submit', async (req, reply) => {
    const event = req.body?.event;
    if (event !== 'COMMENT' && event !== 'REQUEST_CHANGES' && event !== 'APPROVE') return reply.code(400).send({ error: 'Comment, Request changes or Approve?' });
    return prReviews!.submit(req.params.id, event, typeof req.body?.body === 'string' ? req.body.body.slice(0, 60_000) : '');
  });
  app.post<{ Params: { id: string } }>('/api/prreviews/:id/remove', async (req) => {
    await prReviews!.remove(req.params.id, reviewRepo(req.params.id));
    return { ok: true };
  });

  // A chat: Claude Code in a folder, about an item (in its folder, with it as context) or anything, with no branch.
  /** The project, initiative or thread a chat is about, and where that item's folder is now; else null. */
  function chatItem(s: Session): { item: Item; home: string } | null {
    if (s.kind !== 'chat' || !s.itemId) return null;
    const item = items.list().find((i) => i.id === s.itemId);
    return item?.path ? { item, home: items.tree.abs(item.path) } : null;
  }
  /** The item a chat is about, if it runs in that item's folder or has it as its notes folder; else null. */
  function chatInFolder(s: Session): Item | null {
    const at = chatItem(s);
    return at && (at.home === s.worktree || s.dirs.includes(at.home)) ? at.item : null;
  }
  /** Moves a To Do ticket to In Progress as work starts; null if Jira has no such move from where it is. */
  async function startTicket(key: string): Promise<{ moved: boolean; ticket: unknown } | null> {
    const known = jiraSvc.get().tickets[key];
    if (known && known.category !== 'new') return { moved: false, ticket: known };
    const t = startTransition(await jiraSvc.transitions(key));
    if (!t) return null;
    return { moved: true, ticket: await jiraSvc.transition(key, t.id) };
  }
  /** The item, if it's the chat's home or inside it; anything else is refused. */
  function inScope(homeId: string, id: string): Item {
    const all = items.list();
    const it = all.find((i) => i.id === id);
    if (!it || (it.id !== homeId && !pathOf(all, it.id).some((p) => p.id === homeId))) throw new Error('That isn’t in this chat’s scope: its own item or one inside it.');
    return it;
  }
  /** A work item in the scope of the project, initiative or thread a chat writes them for; anything else is refused. */
  function ownWork(homeId: string, id: string): Item {
    const all = items.list();
    const w = all.find((i) => i.id === id);
    if (!w || !isWorkItem(all, w) || !pathOf(all, w.id).some((p) => p.id === homeId)) throw new Error('That isn’t one of the work items in this chat’s scope. Its id comes from add_work_item.');
    return w;
  }
  const workInfo = (w: Item) => ({ id: w.id, title: w.title, ticket: w.links.flatMap((l) => (l.type === 'jira' ? [l.key] : []))[0] ?? null, jira: !ownTickets(items.list(), w) });
  /** Where an item's code is: its project's first checkout, if it's there. */
  function codeHome(item: Item): Repo | null {
    const p = projectOf(items.list(), item);
    const repo = p ? settings.get().agents.repos.find((r) => r.projectId === p.id) : undefined;
    return repo && existsSync(repo.path) ? repo : null;
  }
  /** What a chat about an item is told about it. */
  const chatContext = (item: Item): ChatContext => {
    const all = items.list();
    const parent = all.find((i) => i.id === item.parentId);
    const tickets = jiraSvc.get().tickets;
    return {
      kind: item.kind,
      id: item.id,
      parentRef: parent ? { id: parent.id, kind: parent.kind, title: parent.title } : null,
      title: item.title,
      status: item.status,
      due: item.due,
      notes: item.notes,
      parent: parent?.title ?? null,
      children: all.filter((i) => i.parentId === item.id).map((i) => ({ kind: i.kind, title: i.title, status: i.status, due: i.due })),
      // Its tickets, and a thread's or initiative's work items' tickets (where they live now).
      tickets: [item, ...workItemsOf(all, item.id)].flatMap((x) => x.links.flatMap((l) => (l.type === 'jira' ? [{ key: l.key, summary: tickets[l.key]?.summary, status: tickets[l.key]?.status, url: l.url }] : []))),
      // Its web links, and its artifacts (where a thread's or initiative's web links go now).
      links: [...item.links.flatMap((l) => (l.type === 'url' ? [{ label: l.label, url: l.url }] : [])), ...item.artifacts.flatMap((a) => (a.url ? [{ label: a.title, url: a.url }] : []))],
      home: item.path ? items.tree.abs(item.path) : null,
      tasks: item.taskList.map((t) => ({ done: t.done, text: t.text })),
      // The work items in its scope: its own, and those of the threads and initiatives inside it.
      work: all
        .filter((w) => w.kind === 'task' && isWorkItem(all, w) && pathOf(all, w.id).some((p) => p.id === item.id))
        .map((w) => ({ id: w.id, title: w.title, ticket: w.links.flatMap((l) => (l.type === 'jira' ? [l.key] : []))[0] ?? null, stage: w.stage, status: w.status, on: w.parentId === item.id ? null : (all.find((p) => p.id === w.parentId)?.title ?? null) })),
      jiraWork: !ownTickets(all, item),
    };
  };
  const startChat = async (b: { title?: unknown; question?: unknown; folder?: unknown; itemId?: unknown }) => {
    const item = typeof b.itemId === 'string' ? items.get(b.itemId) : null;
    const context: ChatContext | null = item && chatContext(item);
    const question = typeof b.question === 'string' ? b.question.slice(0, 20_000) : '';
    // A chat about a project, initiative or thread runs in its folder, so what it writes stays with it;
    // or, when its project says where its code is, there, with its folder added for what it writes.
    const picked = typeof b.folder === 'string' && b.folder.trim() ? b.folder.trim() : null;
    const code = !picked && item && context?.home ? codeHome(item) : null;
    const folder = picked || code?.path || context?.home || defaultChatFolder(settings.get().agents) || os.homedir();
    const addDirs = code && context?.home ? [context.home] : [];
    const chat = agents.createChat({ title: chatTitle(typeof b.title === 'string' ? b.title : '', question, context), folder, itemId: item?.id ?? null, prompt: chatPrompt({ question, folder, context, notesAdded: addDirs.length > 0 }), addDirs });
    if (item) await items.addLink(item.id, { type: 'session', sessionId: chat.id });
    return chat;
  };
  app.post<{ Body: { title?: unknown; question?: unknown; folder?: unknown; itemId?: unknown } }>('/api/agents/chats', async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.title !== 'undefined' && typeof b.title !== 'string') return reply.code(400).send({ error: 'The title must be text.' });
    return startChat(b);
  });
  // A thread's or initiative's one chat, in its folder: made the first time, started (or resumed) if it isn't running.
  app.post<{ Params: { id: string }; Body: { cols?: unknown; rows?: unknown } }>('/api/items/:id/chat', async (req, reply) => {
    const item = items.get(req.params.id);
    if (!hasOwnChat(item.kind)) return reply.code(400).send({ error: 'Only a project, an initiative or a thread has a chat of its own.' });
    const { cols, rows } = req.body ?? {};
    const size = typeof cols === 'number' && typeof rows === 'number' ? { cols, rows } : undefined;
    const had = ownChat(agents.list(), item.id);
    if (!had) return startChat({ itemId: item.id });
    if (had.terminal) return had;
    followFolder(had.id);
    return agents.startTerminal(had.id, size);
  });
  // Finishing: what the branch holds, its pull request, and cleaning up once it's merged.
  app.get<{ Params: { id: string } }>('/api/agents/sessions/:id/changes', async (req) => {
    const s = agents.get(req.params.id);
    const changes = await agents.changes(s.id);
    const site = settings.get().jira.site;
    const draft = prDraft({ title: s.title, ticket: s.ticket, ticketUrl: s.ticket && site ? ticketUrl(site, s.ticket) : null, commits: changes.commits });
    return { ...changes, draft };
  });
  app.get<{ Params: { id: string }; Querystring: { file?: string } }>('/api/agents/sessions/:id/diff', async (req, reply) => {
    const file = req.query.file;
    if (typeof file !== 'string' || !file || file.length > 1000) return reply.code(400).send({ error: 'Which file?' });
    return agents.diff(req.params.id, file);
  });
  // An agent moves out of its worktree into a checkout of yours, to use the Unity Editor there: then Unity
  // (if the checkout has a Unity project) and the server's solution are opened on it. The move is done once it
  // answers; if Unity or the solution doesn't open, it says why rather than failing.
  app.post<{ Params: { id: string }; Body: { repoId?: unknown } }>('/api/agents/sessions/:id/move-in', async (req, reply) => {
    if (typeof req.body?.repoId !== 'string') return reply.code(400).send({ error: 'Which checkout?' });
    const moved = await agents.moveIn(req.params.id, req.body.repoId);
    const target = settings.get().agents.repos.find((r) => r.id === req.body?.repoId);
    if (!target) return moved;
    const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
    const [unity, server] = await Promise.all([
      target.unityProject
        ? (opts.openUnity ?? openUnity)(path.join(target.path, target.unityProject)).then((u) => ({ u, e: null }), (e: unknown) => ({ u: null, e: why(e) }))
        : Promise.resolve({ u: null, e: null }),
      target.serverProject
        ? (opts.openSolution ?? openSolution)(path.join(target.path, target.serverProject)).then((a) => ({ a, e: null }), (e: unknown) => ({ a: null, e: why(e) }))
        : Promise.resolve(null),
    ]);
    return { ...moved, target: target.name, unity: unity.u, unityError: unity.e, server: server ? { file: target.serverProject, app: server.a, error: server.e } : null };
  });
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/push', async (req) => {
    await agents.push(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/pr/refresh', async (req) => {
    const s = await agents.refreshPr(req.params.id);
    await linkPrs([s]);
    return s;
  });
  app.post<{ Params: { id: string }; Body: { title?: unknown; body?: unknown; draft?: unknown } }>('/api/agents/sessions/:id/pr', async (req, reply) => {
    const { title, body, draft } = req.body ?? {};
    if (typeof title !== 'string' || typeof body !== 'string') return reply.code(400).send({ error: 'A pull request needs a title and a description.' });
    const s = await agents.openPr(req.params.id, { title, body, draft: draft !== false });
    await linkPrs([s]);
    return s;
  });
  // Push and open the pull request, in one press from the ticket's inspector, and do Jira's part: the PR
  // goes into the ticket's description now, and the ticket moves to review (unless it's there or further
  // along already). With a PR already open it just pushes. A Jira step that fails is said, not thrown:
  // the PR is up either way.
  app.post<{ Params: { id: string }; Body: { draft?: unknown } }>('/api/agents/sessions/:id/ship', async (req) => {
    let s = agents.get(req.params.id);
    const opened = s.pr?.state !== 'OPEN';
    if (opened) {
      const site = settings.get().jira.site;
      const changes = await agents.changes(s.id);
      const draft = prDraft({ title: s.title, ticket: s.ticket, ticketUrl: s.ticket && site ? ticketUrl(site, s.ticket) : null, commits: changes.commits });
      s = await agents.openPr(s.id, { title: draft.title, body: draft.body, draft: req.body?.draft === true });
    } else await agents.push(s.id);
    await linkPrs([s]);
    const pr = s.pr!;
    const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
    let description: Awaited<ReturnType<TicketNotes['addPr']>> | null = null;
    let moved: { to: string } | { stayed: string } | { error: string } | null = null;
    if (s.ticket) {
      description = await ticketNotes.addPr(s.ticket, pr, { now: true });
      try {
        // Where it is now, not as last synced: pressed twice, it isn't moved twice.
        const now = await jiraSvc.fresh(s.ticket);
        if (now && (now.category === 'done' || ticketStage(now))) moved = { stayed: now.status };
        else {
          const t = reviewTransition(await jiraSvc.transitions(s.ticket));
          if (t) {
            await jiraSvc.transition(s.ticket, t.id);
            moved = { to: t.to };
          } else moved = { error: `Jira has no move to review for ${s.ticket} from ${now?.status ?? 'where it is'}.` };
        }
      } catch (err) {
        moved = { error: why(err) };
      }
    }
    return { session: s, opened, description, moved };
  });
  // Frees the checkout an agent works in for another (see Agents.park): closing its Claude if asked.
  app.post<{ Params: { id: string }; Body: { closeClaude?: unknown } }>('/api/agents/sessions/:id/park', async (req) => agents.park(req.params.id, { closeClaude: req.body?.closeClaude === true }));
  // Is the agent holding a checkout done with it? Asked now (its PR from GitHub, its ticket from Jira),
  // when another ticket wants that checkout: if so it's freed, once its Claude is closed.
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/check-done', async (req) => {
    const s = agents.get(req.params.id);
    await agents.refreshPr(s.id).catch(() => undefined);
    if (s.ticket && (await jiraSvc.configured())) await jiraSvc.fresh(s.ticket).catch(() => undefined);
    const now0 = agents.get(s.id);
    if (now0.inPlace && doneWhy(now0)) owed.add(s.id);
    freeDoneCheckouts();
    const now = agents.get(s.id);
    return { session: now, done: doneWhy(now) ?? (s.inPlace && !now.inPlace ? 'done' : null) };
  });
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/pr/ask', async (req) => {
    agents.askForPr(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/agents/sessions/:id/finish', async (req) => {
    const { note } = await agents.finish(req.params.id);
    await unlinkSession(req.params.id);
    return { ok: true, note };
  });
  app.get('/api/agents/worktrees', async () => agents.worktrees());
  app.post<{ Body: { repoId?: unknown; path?: unknown; deleteBranch?: unknown } }>('/api/agents/worktrees/remove', async (req, reply) => {
    const { repoId, path: dest, deleteBranch } = req.body ?? {};
    if (typeof repoId !== 'string' || typeof dest !== 'string') return reply.code(400).send({ error: 'Need a repo and a worktree path.' });
    return { ok: true, ...(await agents.removeWorktree(repoId, dest, deleteBranch === true)) };
  });
  // ---------- Clean up: an audit of dead agents and worktrees, and cleaning out the ones you tick ----------
  const cleanupAudit = async (): Promise<CleanupAudit> =>
    auditCleanup({
      // Paths as git gives them (symlinks resolved), so they compare.
      sessions: agents.list().map((s) => ({ ...s, worktree: s.kind === 'agent' ? realPath(s.worktree) : s.worktree })),
      repos: settings.get().agents.repos.map((r) => ({ ...r, path: realPath(r.path), worktreeRoot: realPath(factoryFolder(r)) })),
      worktrees: await agents.worktrees(),
      ticket: (key) => jiraSvc.get().tickets[key],
      item: (id) => items.list().find((i) => i.id === id),
      inUse: (prReviews?.get() ?? []).map((r) => realPath(r.worktree)),
      now: new Date(),
    });
  app.get('/api/cleanup', async () => {
    // Pull requests merged since the last check count.
    await agents.refreshOpenPrs();
    return cleanupAudit();
  });
  app.post<{ Body: { keys?: unknown } }>('/api/cleanup', async (req, reply) => {
    const keys = req.body?.keys;
    if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) return reply.code(400).send({ error: 'Which ones? Send their keys.' });
    // Judged afresh: only what's still listed, and not stopped, is cleaned.
    const audit = await cleanupAudit();
    const results: { key: string; title: string; ok: boolean; note: string | null }[] = [];
    for (const key of new Set(keys as string[])) {
      const e = audit.entries.find((x) => x.key === key);
      if (!e) {
        results.push({ key, title: key, ok: false, note: 'It isn’t listed any more.' });
        continue;
      }
      if (e.blocked) {
        results.push({ key, title: e.title, ok: false, note: `Left: ${e.blocked}.` });
        continue;
      }
      try {
        let note: string | null = null;
        if (e.action === 'finish' && e.sessionId) note = (await agents.finish(e.sessionId)).note;
        else if (e.action === 'forget' && e.sessionId) note = (await agents.remove(e.sessionId, { worktree: false, branch: false })).note;
        else if (e.action === 'remove-worktree' && e.path) note = (await agents.removeWorktree(e.repoId, e.path, true)).note;
        else if (e.action === 'prune') await agents.prune(e.repoId);
        if (e.sessionId) await unlinkSession(e.sessionId);
        results.push({ key, title: e.title, ok: true, note });
      } catch (err) {
        results.push({ key, title: e.title, ok: false, note: (err as Error).message });
      }
    }
    return { results, audit: await cleanupAudit() };
  });
  // ---------- Clean up one environment, from its card: refused while it's in use, asks when it may be ----------
  const envCleanupOf = async (envId: string): Promise<{ check: EnvCleanupCheck; sessions: { id: string; finish: boolean }[]; server: boolean; tests: boolean }> => {
    const env = (await environments.list()).find((e) => e.id === envId);
    if (!env) throw new EnvError(404, 'No such environment.');
    const there = env.worktree
      ? agents.list().filter((s) => s.id === env.worktree!.sessionId)
      : agents.list().filter((s) => s.kind === 'agent' && s.inPlace && s.repoId === env.id && s.status !== 'failed');
    const read = async <T,>(p: () => Promise<T>): Promise<T | null> => {
      try {
        return await p();
      } catch {
        return null;
      }
    };
    const found: EnvCleanupAgent[] = await Promise.all(
      there.map(async (s) => {
        const ready = s.status === 'ready';
        const changes = ready ? await read(() => agents.changes(s.id)) : null;
        const uncommitted = ready ? await read(() => agents.uncommitted(s.id)) : null;
        const done = sessionDone(s, {
          ticket: s.ticket ? jiraSvc.get().tickets[s.ticket] : undefined,
          item: s.itemId ? items.list().find((i) => i.id === s.itemId) : undefined,
          worktree: changes && changes.ahead === 0 ? { merged: 'in-base', changes: changes.uncommitted } : null,
        });
        return { session: s, done, uncommitted, ahead: changes?.ahead ?? null, unpushed: changes ? (changes.remote ? changes.remote.ahead : 'never') : null };
      }),
    );
    const serverStarting = env.runs.some((r) => r.live);
    const tests = env.tests?.run?.live === true;
    const check = envCleanup({ name: env.name, kind: env.worktree ? 'worktree' : 'checkout', changes: env.changes, server: env.server, serverStarting, testsRunning: tests, agents: found });
    // In a checkout, only an agent that's surely done is forgotten; the rest are parked.
    const sessions = found.map((a) => ({ id: a.session.id, finish: env.worktree !== null || a.done?.sure === true }));
    return { check, sessions, server: env.server !== null || serverStarting, tests };
  };
  app.get<{ Params: { id: string } }>('/api/environments/:id/cleanup', async (req) => (await envCleanupOf(req.params.id)).check);
  app.post<{ Params: { id: string }; Body: { anyway?: unknown } }>('/api/environments/:id/cleanup', async (req, reply) => {
    const id = req.params.id;
    // Judged afresh: what's in use now stops it, and what asks needs `anyway`.
    const plan = await envCleanupOf(id);
    if (plan.check.does.length === 0) return reply.code(400).send({ error: 'There’s nothing to clean up here.', check: plan.check });
    if (plan.check.stops.length > 0) return reply.code(409).send({ error: `It’s still in use: ${plan.check.stops.join(' ')}`, check: plan.check });
    if (plan.check.asks.length > 0 && req.body?.anyway !== true) return reply.code(409).send({ error: `Clean it up anyway? ${plan.check.asks.join(' ')}`, check: plan.check });
    const notes: string[] = [];
    if (plan.tests) {
      try {
        environments.stopTests(id);
      } catch {
        // Ended by itself meanwhile.
      }
    }
    if (plan.server) {
      try {
        await environments.stop(id);
      } catch {
        // Ended by itself meanwhile.
      }
    }
    for (const s of plan.sessions) {
      if (s.finish) {
        const { note } = await agents.finish(s.id);
        await unlinkSession(s.id);
        if (note) notes.push(note);
      } else {
        await agents.park(s.id, { closeClaude: true });
      }
    }
    return { ok: true, notes };
  });
  app.post<{ Params: { id: string } }>('/api/agents/repos/:id/prune', async (req) => {
    await agents.prune(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/agents/repos/:id/fetch', async (req) => {
    await agents.fetch(req.params.id);
    return { ok: true };
  });
  // Settings checks a folder before you add it as a repo.
  app.post<{ Body: { path?: unknown } }>('/api/agents/check-repo', async (req) => {
    const dir = typeof req.body?.path === 'string' ? req.body.path.trim().replace(/\/+$/, '') : '';
    if (!dir.startsWith('/')) return { ok: false, message: 'Give the folder’s full path, starting with /.' };
    const git = new Git();
    if (!(await git.isRepo(dir))) return { ok: false, message: 'That folder isn’t a git checkout.' };
    const origin = (await git.git(dir, ['remote', 'get-url', 'origin']).catch(() => '')).trim();
    return { ok: true, message: origin ? `A checkout of ${origin}.` : 'A git checkout with no origin remote.' };
  });

  // ---------- Data: the database and its backups ----------
  const dataInfo = () => {
    const size = (f: string) => {
      try {
        return statSync(f).size;
      } catch {
        return 0;
      }
    };
    return { file: db.file, size: size(db.file) + size(`${db.file}-wal`), schema: db.version(), backupDir: backups.dir, backups: backups.list() };
  };
  app.get('/api/data', async () => dataInfo());
  app.post('/api/data/backup', async () => {
    backups.backUp('manual');
    return dataInfo();
  });

  app.post('/api/secrets/check', async () => checkSecrets(opts.secrets));

  app.post('/api/restart', async (_req, reply) => {
    if (!opts.exit) return reply.code(409).send({ error: 'This Workbench can’t restart itself. Stop and start it by hand.' });
    // Only to code that loads: a restart into broken code would leave Workbench down, and its chats out of reach.
    const broken = opts.checkCode ? await opts.checkCode() : null;
    if (broken) return reply.code(409).send({ error: `The server’s code on disk doesn’t load, so it kept running as it is. ${broken}` });
    reply.raw.once('finish', () => setTimeout(() => opts.exit?.(), 100));
    return { ok: true };
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    reply.raw.write(`data: ${JSON.stringify({ type: 'lights', lights: lights.current() })}\n\n`);
    hub.add(reply.raw);
    // A comment every 25s keeps idle connections from being dropped.
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => clearInterval(ping));
  });

  if (existsSync(path.join(opts.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: opts.webDist });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/html')
        .send('<!doctype html><title>Workbench</title><p>The web UI isn’t built yet. Run <code>npm run build</code>, then reload.</p>'),
    );
  }

  app.setNotFoundHandler(async (req, reply) => {
    return reply.code(404).send({ error: `Not found: ${req.method} ${req.url}` });
  });

  return { app, lights, hub, items, jira: jiraSvc, calendar, watcher, google, db, backups, agents, environments };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function signInPage(ok: boolean, message: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Workbench · Google sign-in</title>
<body style="font:16px -apple-system,system-ui,sans-serif;background:#1b1714;color:#ece4d8;padding:48px;max-width:640px">
<h1 style="color:${ok ? '#5fd38a' : '#ff6a5f'}">${ok ? 'Signed in to Google' : 'Google sign-in failed'}</h1>
<p>${escapeHtml(message)}</p></body>`;
}

/** An image's type from its first bytes, as the extension to keep it under; null if it isn't one an icon may be. */
export function imageType(b: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | 'svg' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  const head = b.subarray(0, 1024).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'svg';
  return null;
}
