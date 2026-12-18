import type { BranchSwitch, SwitchAnswer } from '../../shared/branchSwitch.ts';
import type { ServerStatus } from '../../shared/serverStatus.ts';
import type { Environment, ProjectEnvironments } from '../../shared/projectEnvs.ts';
import type { DiscardedPatch, Lingering } from '../../shared/lingering.ts';
import type { Health, LiveEvent } from '../../shared/api.ts';
import type { CalendarState, GoogleStatus } from '../../shared/calendar.ts';
import type { AlertState } from '../../shared/meetings.ts';
import type { Lights } from '../../shared/lights.ts';
import type { Settings } from '../../shared/settings.ts';
import type { Item, ItemDraft, ItemPatch, LinkDraft } from '../../shared/items.ts';
import type { TaskEdit } from '../../shared/taskList.ts';
import type { BranchChanges, PullRequest, Session, WorktreeInfo } from '../../shared/agents.ts';
import type { CleanupAudit } from '../../shared/cleanup.ts';
import type { EnvCleanupCheck } from '../../shared/envCleanup.ts';
import type { Clarification } from '../../shared/ticketNotes.ts';
import type { ReviewState } from '../../shared/reviews.ts';
import type { SlackState } from '../../shared/slack.ts';
import type { Proposal } from '../../shared/proposals.ts';
import type { PlanMark, PlanState } from '../../shared/plan.ts';
import type { WrapUp } from '../../shared/wrapup.ts';
import type { PrReview, ReviewEvent } from '../../shared/prReview.ts';
import type { JiraTransition } from '../../shared/jira.ts';
import type { JiraState, JiraTicket, NewTicket } from '../../shared/jira.ts';
import type { EnvironmentInfo, ServerRun, TestRun } from '../../shared/environments.ts';

export interface DataInfo {
  file: string;
  size: number;
  schema: number;
  backupDir: string;
  backups: { name: string; size: number; at: string }[];
}
import type { TabId } from '../../shared/types.ts';
import type { ProjectQueueState, QueueState } from '../../shared/queue.ts';

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `${method} ${url} failed (${res.status})`);
  }
  return data;
}

export const api = {
  health: () => request<Health>('GET', '/api/health'),
  serverStatus: () => request<ServerStatus>('GET', '/api/server-status'),
  settings: () => request<Settings>('GET', '/api/settings'),
  saveSettings: (s: Settings) => request<Settings>('PUT', '/api/settings', s),
  lights: () => request<Lights>('GET', '/api/lights'),
  ackLight: (tab: TabId) => request<Lights>('POST', `/api/lights/${tab}/ack`, {}),
  testLight: (tab: TabId, level: 'green' | 'red') => request<Lights>('POST', '/api/lights/test', { tab, level }),
  clearTestLights: () => request<Lights>('DELETE', '/api/lights/test'),
  checkSecrets: () => request<{ ok: boolean; error?: string }>('POST', '/api/secrets/check', {}),
  calendar: () => request<CalendarState>('GET', '/api/calendar'),
  refreshCalendar: () => request<CalendarState>('POST', '/api/calendar/refresh', {}),
  alerts: () => request<AlertState>('GET', '/api/meetings/alerts'),
  dismissWarning: (key: string) => request<AlertState>('POST', '/api/meetings/dismiss', { key }),
  snooze: (occurrence: string, minutes: number) => request<AlertState>('POST', '/api/meetings/snooze', { occurrence, minutes }),
  join: (occurrence: string) => request<AlertState>('POST', '/api/meetings/join', { occurrence }),
  testWarning: () => request<{ ok: true }>('POST', '/api/meetings/test-warning', {}),
  testSound: (level: 'first' | 'final') => request<{ ok: true }>('POST', '/api/meetings/test-sound', { level }),
  googleStatus: () => request<GoogleStatus>('GET', '/api/google/status'),
  importGoogleClient: (fileText: string) => request<GoogleStatus>('POST', '/api/google/client', { fileText }),
  removeGoogleClient: () => request<GoogleStatus>('DELETE', '/api/google/client'),
  googleSignIn: () => request<{ url: string }>('POST', '/api/google/signin', {}),
  googleSignOut: () => request<GoogleStatus>('POST', '/api/google/signout', {}),
  googleTest: () => request<{ ok: boolean; message: string }>('POST', '/api/google/test', {}),
  items: () => request<Item[]>('GET', '/api/items'),
  addItem: (d: ItemDraft) => request<Item>('POST', '/api/items', d),
  itemFile: (id: string, path: string) => request<{ path: string; size: number; binary: boolean; text: string }>('GET', `/api/items/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`),
  revealItem: (id: string) => request<{ path: string }>('POST', `/api/items/${encodeURIComponent(id)}/reveal`),
  setProjectIcon: async (id: string, file: Blob): Promise<Item> => {
    const res = await fetch(`/api/items/${encodeURIComponent(id)}/icon`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
    const data = (await res.json().catch(() => ({}))) as Item & { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Setting the icon failed (${res.status})`);
    return data;
  },
  removeProjectIcon: (id: string) => request<Item>('DELETE', `/api/items/${encodeURIComponent(id)}/icon`),
  updateItem: (id: string, p: ItemPatch) => request<Item>('PUT', `/api/items/${encodeURIComponent(id)}`, p),
  openItemChat: (id: string) => request<Session>('POST', `/api/items/${encodeURIComponent(id)}/chat`, {}),
  editTaskList: (id: string, edit: TaskEdit) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/task-list`, edit),
  placeItem: (id: string, beside: string, after: boolean) => request<Item[]>('POST', `/api/items/${encodeURIComponent(id)}/place`, { beside, after }),
  moveItem: (id: string, delta: number) => request<Item[]>('POST', `/api/items/${encodeURIComponent(id)}/move`, { delta }),
  deleteItem: (id: string) => request<{ ok: true }>('DELETE', `/api/items/${encodeURIComponent(id)}`),
  defineWork: (id: string, d: { title: string; brief: string; ticket: string }) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/define-work`, d),
  addLink: (id: string, link: LinkDraft) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/links`, link),
  removeArtifact: (id: string, file: string) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/artifacts/remove`, { file }),
  removeLink: (id: string, linkId: string) => request<Item>('DELETE', `/api/items/${encodeURIComponent(id)}/links/${encodeURIComponent(linkId)}`),
  clearFlag: (id: string) => request<Item>('POST', `/api/items/${encodeURIComponent(id)}/flag/clear`, {}),
  jira: () => request<JiraState>('GET', '/api/jira'),
  syncJira: () => request<JiraState>('POST', '/api/jira/sync', {}),
  jiraCredentials: () => request<{ site: string; email: string; tokenSaved: boolean }>('GET', '/api/jira/credentials'),
  saveJiraCredentials: (c: { site: string; email: string; token?: string }) => request<{ ok: true; tokenSaved: boolean }>('PUT', '/api/jira/credentials', c),
  disconnectJira: () => request<{ ok: true }>('DELETE', '/api/jira/credentials'),
  testJira: () => request<{ ok: boolean; message: string }>('POST', '/api/jira/test', {}),
  dismissTicket: (key: string) => request<JiraState>('POST', '/api/jira/dismiss', { key }),
  ingestTicket: (key: string, to: { kind: 'task' | 'initiative'; parentId?: string | null } | { itemId: string }) => request<Item>('POST', '/api/jira/ingest', { key, ...to }),
  jiraDefaults: (itemId: string) => request<{ project: string | null; parent: string | null; issueType: string }>('GET', `/api/items/${encodeURIComponent(itemId)}/jira-defaults`),
  issueTypes: (project: string) => request<{ name: string; subtask: boolean; level: number }[]>('GET', `/api/jira/issue-types?project=${encodeURIComponent(project)}`),
  createTicket: (itemId: string, t: NewTicket) => request<{ ticket: JiraTicket; item: Item }>('POST', `/api/items/${encodeURIComponent(itemId)}/jira`, t),
  sortTickets: (keys: string[]) => request<{ filed: number; errors: string[] }>('POST', '/api/jira/sort', { keys }),
  dataInfo: () => request<DataInfo>('GET', '/api/data'),
  backUp: () => request<DataInfo>('POST', '/api/data/backup', {}),
  sessions: () => request<Session[]>('GET', '/api/agents'),
  startSession: (b: { inPlace?: string | null; repoId: string; title?: string; ticket?: string | null; branch?: string; dirs?: string[]; itemId?: string; notes?: string }) =>
    request<Session>('POST', '/api/agents/sessions', b),
  startClaude: (id: string, size?: { cols: number; rows: number }) => request<Session>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/start`, size ?? {}),
  interruptClaude: (id: string) => request<{ ok: true }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/interrupt`, {}),
  closeClaude: (id: string) => request<{ ok: true }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/close`, {}),
  environments: () => request<EnvironmentInfo[]>('GET', '/api/environments'),
  runServer: (id: string, config: string) => request<ServerRun>('POST', `/api/environments/${encodeURIComponent(id)}/server`, { config }),
  runTests: (id: string) => request<TestRun>('POST', `/api/environments/${encodeURIComponent(id)}/tests`, {}),
  testOutput: (id: string) => request<{ text: string }>('GET', `/api/environments/${encodeURIComponent(id)}/tests/output`),
  stopTests: (id: string) => request<{ ok: true }>('POST', `/api/environments/${encodeURIComponent(id)}/tests/stop`, {}),
  answerSwitch: (id: string, answer: SwitchAnswer) => request<{ switched: BranchSwitch | null }>('POST', `/api/environments/${encodeURIComponent(id)}/switch`, { answer }),
  stopServer: (id: string) => request<{ ok: true }>('POST', `/api/environments/${encodeURIComponent(id)}/server/stop`, {}),
  openRider: (id: string) => request<{ app: string }>('POST', `/api/environments/${encodeURIComponent(id)}/rider`, {}),
  openEnvUnity: (id: string) => request<{ version: string; already: boolean }>('POST', `/api/environments/${encodeURIComponent(id)}/unity`, {}),
  removeSession: (id: string, o: { worktree: boolean; branch: boolean }) => request<{ ok: true; note: string | null }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/remove`, o),
  slack: () => request<SlackState>('GET', '/api/slack'),
  refreshSlack: () => request<SlackState>('POST', '/api/slack/refresh', {}),
  slackDone: (id: string, done: boolean) => request<SlackState>('POST', `/api/slack/items/${encodeURIComponent(id)}/done`, { done }),
  testSlack: () => request<{ ok: boolean; message: string }>('POST', '/api/slack/test', {}),
  reviews: () => request<ReviewState>('GET', '/api/reviews'),
  refreshReviews: () => request<ReviewState>('POST', '/api/reviews/refresh', {}),
  reviewChat: (url: string) => request<Session>('POST', '/api/reviews/chat', { url }),
  proposals: () => request<Proposal[]>('GET', '/api/proposals'),
  applyProposal: (id: string, rows: { id: string; title: string }[]) => request<Proposal>('POST', `/api/proposals/${encodeURIComponent(id)}/apply`, { rows }),
  dismissProposal: (id: string) => request<Proposal>('POST', `/api/proposals/${encodeURIComponent(id)}/dismiss`, {}),
  plan: () => request<PlanState>('GET', '/api/assistant/plan'),
  planDay: () => request<PlanState>('POST', '/api/assistant/plan', {}),
  tagToday: (ref: string) => request<PlanState>('POST', '/api/today', { ref }),
  untagToday: (ref: string) => request<PlanState>('POST', '/api/today/remove', { ref }),
  markPlan: (ref: string, mark: PlanMark | null) => request<PlanState>('POST', '/api/assistant/plan/mark', { ref, mark }),
  wrapups: () => request<WrapUp[]>('GET', '/api/wrapups'),
  startWrapUp: (b: { itemId?: string; sessionId?: string }) => request<WrapUp>('POST', '/api/wrapups', b),
  ticketPrs: (key: string, fresh = false) => request<{ prs: PullRequest[]; error: string | null }>('GET', `/api/jira/prs?key=${encodeURIComponent(key)}${fresh ? '&fresh=1' : ''}`),
  clarifications: (key: string) => request<Clarification[]>('GET', `/api/jira/clarifications?key=${encodeURIComponent(key)}`),
  moveIn: (id: string, repoId: string) =>
    request<{ session: Session; previous: string; stashed: string | null; target: string; unity: { version: string; already: boolean } | null; unityError: string | null; server: { file: string; app: string | null; error: string | null } | null }>(
      'POST',
      `/api/agents/sessions/${encodeURIComponent(id)}/move-in`,
      { repoId },
    ),
  queue: () => request<QueueState>('GET', '/api/queue'),
  runQueue: () => request<{ started: string[] }>('POST', '/api/queue/run'),
  setQueue: (projectId: string, on: boolean) => request<ProjectQueueState>('PUT', `/api/queue/${encodeURIComponent(projectId)}`, { on }),
  startTicket: (key: string) => request<{ moved: boolean; ticket: JiraTicket | null }>('POST', '/api/jira/start', { key }),
  jiraTransitions: (key: string) => request<JiraTransition[]>('GET', `/api/jira/transitions?key=${encodeURIComponent(key)}`),
  wrapUpJira: (id: string, b: { key: string; transitionId: string | null; transitionName: string | null; comment: string }) => request<WrapUp>('POST', `/api/wrapups/${encodeURIComponent(id)}/jira`, b),
  wrapUpSlack: (id: string, index: number, text: string) => request<WrapUp>('POST', `/api/wrapups/${encodeURIComponent(id)}/slack`, { index, text }),
  closeWrapUpTask: (id: string) => request<WrapUp>('POST', `/api/wrapups/${encodeURIComponent(id)}/close-task`, {}),
  dismissWrapUp: (id: string) => request<WrapUp>('POST', `/api/wrapups/${encodeURIComponent(id)}/dismiss`, {}),
  prReviews: () => request<PrReview[]>('GET', '/api/prreviews'),
  startPrReview: (url: string) => request<PrReview>('POST', '/api/prreviews', { url }),
  runPrReview: (id: string, flags: string[]) => request<PrReview>('POST', `/api/prreviews/${encodeURIComponent(id)}/run`, { flags }),
  stopPrReview: (id: string) => request<{ ok: true }>('POST', `/api/prreviews/${encodeURIComponent(id)}/stop`, {}),
  addPrDraft: (id: string, d: { body: string; path?: string; line?: number }) => request<PrReview>('POST', `/api/prreviews/${encodeURIComponent(id)}/drafts`, d),
  editPrDraft: (id: string, draft: string, p: { body?: string; include?: boolean }) => request<PrReview>('PUT', `/api/prreviews/${encodeURIComponent(id)}/drafts/${encodeURIComponent(draft)}`, p),
  deletePrDraft: (id: string, draft: string) => request<PrReview>('DELETE', `/api/prreviews/${encodeURIComponent(id)}/drafts/${encodeURIComponent(draft)}`),
  submitPrReview: (id: string, event: ReviewEvent, body: string) => request<PrReview>('POST', `/api/prreviews/${encodeURIComponent(id)}/submit`, { event, body }),
  removePrReview: (id: string) => request<{ ok: true }>('POST', `/api/prreviews/${encodeURIComponent(id)}/remove`, {}),
  startToday: () => request<Session>('POST', '/api/assistant/today', {}),
  startChat: (b: { title?: string; question?: string; folder?: string; itemId?: string }) => request<Session>('POST', '/api/agents/chats', b),
  changes: (id: string) => request<BranchChanges>('GET', `/api/agents/sessions/${encodeURIComponent(id)}/changes`),
  diff: (id: string, file: string) => request<{ text: string; cut: boolean }>('GET', `/api/agents/sessions/${encodeURIComponent(id)}/diff?file=${encodeURIComponent(file)}`),
  pushBranch: (id: string) => request<{ ok: true }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/push`, {}),
  refreshPr: (id: string) => request<Session>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/pr/refresh`, {}),
  lingering: (envId: string) => request<Lingering>('GET', `/api/environments/${encodeURIComponent(envId)}/lingering`),
  lingeringDiff: (envId: string, file: string) => request<{ text: string }>('GET', `/api/environments/${encodeURIComponent(envId)}/lingering/diff?file=${encodeURIComponent(file)}`),
  discard: (envId: string, files: string[]) => request<DiscardedPatch>('POST', `/api/environments/${encodeURIComponent(envId)}/discard`, { files }),
  restoreDiscarded: (envId: string, name: string) => request<{ ok: true }>('POST', `/api/environments/${encodeURIComponent(envId)}/restore`, { name }),
  park: (id: string, closeClaude: boolean) => request<Session>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/park`, { closeClaude }),
  checkDone: (id: string) => request<{ session: Session; done: string | null }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/check-done`, {}),
  ship: (id: string, draft: boolean) =>
    request<{
      session: Session;
      opened: boolean;
      description: 'added' | 'there' | 'off' | { error: string } | null;
      moved: { to: string } | { stayed: string } | { error: string } | null;
    }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/ship`, { draft }),
  openPr: (id: string, b: { title: string; body: string; draft: boolean }) => request<Session>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/pr`, b),
  askForPr: (id: string) => request<{ ok: true }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/pr/ask`, {}),
  finishSession: (id: string) => request<{ ok: true; note: string | null }>('POST', `/api/agents/sessions/${encodeURIComponent(id)}/finish`, {}),
  worktrees: () => request<{ repoId: string; error: string | null; worktrees: WorktreeInfo[] }[]>('GET', '/api/agents/worktrees'),
  removeWorktree: (repoId: string, path: string, deleteBranch: boolean) => request<{ ok: true; note: string | null }>('POST', '/api/agents/worktrees/remove', { repoId, path, deleteBranch }),
  cleanup: () => request<CleanupAudit>('GET', '/api/cleanup'),
  cleanOut: (keys: string[]) => request<{ results: { key: string; title: string; ok: boolean; note: string | null }[]; audit: CleanupAudit }>('POST', '/api/cleanup', { keys }),
  envCleanup: (id: string) => request<EnvCleanupCheck>('GET', `/api/environments/${encodeURIComponent(id)}/cleanup`),
  cleanUpEnv: (id: string, anyway: boolean) => request<{ ok: true; notes: string[] }>('POST', `/api/environments/${encodeURIComponent(id)}/cleanup`, { anyway }),
  pruneRepo: (id: string) => request<{ ok: true }>('POST', `/api/agents/repos/${encodeURIComponent(id)}/prune`, {}),
  fetchRepo: (id: string) => request<{ ok: true }>('POST', `/api/agents/repos/${encodeURIComponent(id)}/fetch`, {}),
  projectEnvironments: (id: string) => request<ProjectEnvironments>('GET', `/api/projects/${encodeURIComponent(id)}/environments`),
  saveProjectEnvironments: (id: string, environments: Environment[], queue?: boolean) => request<ProjectEnvironments>('PUT', `/api/projects/${encodeURIComponent(id)}/environments`, { environments, queue }),
  checkRepo: (path: string) => request<{ ok: boolean; message: string }>('POST', '/api/agents/check-repo', { path }),
  restart: () => request<{ ok: true }>('POST', '/api/restart', {}),
};

/** A window event the page fires when a ticket's clarifications change; its detail is the ticket's key. */
export const CLARIFICATIONS_EVENT = 'workbench:clarifications';
/** A project's work queue changed (switched, started something, or failed to): read them again. */
export const QUEUE_EVENT = 'workbench:queue';

/** Follows /api/events; EventSource reconnects by itself after a restart. */
export function subscribe(onEvent: (e: LiveEvent) => void): () => void {
  const source = new EventSource('/api/events');
  source.onmessage = (m) => onEvent(JSON.parse(m.data as string) as LiveEvent);
  return () => source.close();
}
