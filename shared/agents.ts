// Agents: Claude Code sessions, each in its own git worktree made from a host checkout, and chats: Claude
// Code in a folder, with no branch, for talking things through. Repos and their worktree rules come from
// each project's environments (shared/projectEnvs.ts); sessions are in the database. Pure helpers here; git and processes are the server's.

import { ARTIFACTS_DIR } from './artifacts.ts';
import { TASKS_FILE } from './taskList.ts';
import type { TicketDetails } from './jira.ts';

export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'manual' | 'plan';
const MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'auto', 'manual', 'plan'];

export interface SparsePreset {
  name: string;
  dirs: string[];
}

/**
 * A checkout Workbench knows, built from a project's environments (shared/projectEnvs.ts): the checkout
 * itself, with its worktree factory's rules folded in when it has one.
 */
export interface Repo {
  id: string;
  name: string;
  /** A full checkout. */
  path: string;
  /** The project whose environment it is. */
  projectId: string;
  /** Unity (a branch per agent, opened in Unity) or a web app's (agents stay on its branch). */
  kind: 'unity' | 'web';
  /** It has a worktree factory: new session worktrees are made from this checkout. Off: its worktrees are only listed. */
  hostsWorktrees: boolean;
  /** The factory's name, or empty. */
  factoryName: string;
  /** How many worktrees of it may exist at once; 0 when it has no factory. */
  worktreeLimit: number;
  /** The command its tests run with, set in the project; empty for the default. */
  test: string;
  /** Where new worktrees go; empty means `<path>-worktrees` beside the checkout. */
  worktreeRoot: string;
  /** What a new branch starts from, as a remote branch: `main` means origin/main. */
  base: string;
  /** Put before every branch name, like `cfish/`. */
  branchPrefix: string;
  /** Sparse worktrees: only `defaultDirs` (or the folders you pick) and the files at the root. */
  sparse: boolean;
  defaultDirs: string[];
  presets: SparsePreset[];
  /**
   * The Unity project inside the checkout, like `CubeUnity`; empty when it has none. A checkout with one
   * is a place an agent can work directly: "Move to <name>" moves it there and opens Unity.
   */
  unityProject: string;
  /** The server's solution inside the checkout, like `Backend/CubeBackend.sln`, opened in Rider beside Unity when testing; empty for none. */
  serverProject: string;
  /**
   * A web app the checkout serves, by its address (`http://localhost:4646` for Workbench itself); empty
   * for none. It makes the checkout an environment whose app is up or down.
   */
  appUrl: string;
  /**
   * An agent working directly in the checkout: `new` puts it on a branch of its own (the checkout's
   * changes stashed first); `current` keeps the checkout's branch (`main`, say), for one-at-a-time work.
   */
  agentBranch: AgentBranch;
  /** Its worktree factory's agents land their own work on the base and finish (see Factory.land). */
  land: boolean;
  /** Run in each new worktree before Claude starts, like `npm ci`; empty for nothing. */
  setup: string;
  /** Its project's work queue may start work items directly in the checkout (`queue: true` on it). */
  queueInPlace: boolean;
  /** Its project's work queue may start work items in new worktrees from its factory (`queue: true` on that). */
  queueWorktrees: boolean;
}

export type AgentBranch = 'new' | 'current';

/** What kind of environment a checkout is, from what it has: a Unity project, a web app, or neither. */
export type EnvKind = 'unity' | 'app';
export function envKind(r: Pick<Repo, 'kind'>): EnvKind {
  return r.kind === 'web' ? 'app' : 'unity';
}

/** A web app's address, or empty: http(s) only, without a trailing slash. */
export function cleanAppUrl(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) return '';
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href.replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

export interface AgentSettings {
  /**
   * The checkouts, from every project's environments: filled in by the server, never saved. Settings
   * saved before environments held theirs here, moved into projects once at startup.
   */
  repos: Repo[];
  permissionMode: PermissionMode;
  /** Where a chat starts unless you pick another folder; empty means the folder holding the first repo. */
  chatFolder: string;
  chatPermissionMode: PermissionMode;
  /** Start a thread with a briefing on weekday mornings. */
  daily: boolean;
  /** When, local time, HH:MM. */
  dailyAt: string;
  /** The model Plan my day runs on: an alias like sonnet or opus. */
  planModel: string;
}

export function defaultAgentSettings(): AgentSettings {
  return { repos: [], permissionMode: 'default', chatFolder: '', chatPermissionMode: 'default', daily: true, dailyAt: '08:30', planModel: 'sonnet' };
}

/** The folder a new chat starts in: the setting, else the folder holding the first repo, else null (home). */
export function defaultChatFolder(a: Pick<AgentSettings, 'chatFolder' | 'repos'>): string | null {
  if (a.chatFolder) return a.chatFolder;
  const first = a.repos[0]?.path;
  if (!first) return null;
  const parent = first.replace(/\/+$/, '').replace(/\/[^/]+$/, '');
  return parent || null;
}

export type SessionStatus = 'creating' | 'ready' | 'failed';

/** What Claude is doing, from its hooks, while its terminal runs. Null while it waits at the prompt (a resume). */
export type Activity = 'working' | 'needs-you' | 'idle';

export type SessionKind = 'agent' | 'chat';

export interface Session {
  id: string;
  /** An agent works on a branch in its own worktree; a chat just talks, in a folder. */
  kind: SessionKind;
  /** Claude Code's session id: the first open starts it with this id, later ones resume it. */
  claudeId: string;
  title: string;
  /** Empty for a chat. */
  repoId: string;
  /** Empty for a chat. */
  branch: string;
  /** Where Claude runs: the worktree, or a chat's folder; for an agent working in place, the checkout itself. */
  worktree: string;
  /**
   * The agent works directly in a checkout of yours (cube, say), on its branch there, not in a worktree
   * of its own: so the Unity Editor that has that checkout open is its to check its work in. Finishing
   * or removing it never removes the checkout.
   */
  inPlace: boolean;
  /**
   * It left the checkout it worked in (its PR done, its ticket in QA, or parked to free the checkout for
   * another agent) and has no folder yet: `worktree` is where its worktree goes, made when it's resumed.
   * Its branch, commits, PR and conversation are kept.
   */
  parked: boolean;
  /** Sparse folders, or empty for a full worktree. */
  dirs: string[];
  /** The initiative or task it's for, if any. */
  itemId: string | null;
  ticket: string | null;
  prompt: string;
  status: SessionStatus;
  /** While creating: the step it's on. Failed: why. */
  note: string | null;
  /** When Claude Code was first opened for it; null until then. */
  startedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Live, not saved: Claude Code is running in Workbench's terminal. */
  terminal: boolean;
  activity: Activity | null;
  /** "Claude needs your permission to use Bash", or why the terminal ended. */
  activityNote: string | null;
  activityAt: string | null;
  /** Its pull request on GitHub, as last seen; for a review chat, the one it reviews. */
  pr: PullRequest | null;
  /** A day's thread on the Assistant tab: that day, YYYY-MM-DD. */
  day: string | null;
}

export type PrState = 'OPEN' | 'CLOSED' | 'MERGED';

export interface PullRequest {
  number: number;
  url: string;
  title: string;
  state: PrState;
  draft: boolean;
  checkedAt: string;
}

/** One file that differs from where the branch started, committed or not. */
export interface FileChange {
  path: string;
  /** A added, M modified, D deleted, T type changed, ? untracked (not added to git yet). */
  status: 'A' | 'M' | 'D' | 'T' | '?';
  /** Lines; null for a binary file or an untracked one. */
  added: number | null;
  removed: number | null;
}

export interface Commit {
  sha: string;
  subject: string;
  at: string;
}

/** What a session's branch holds, against origin/<base> and its own remote branch. */
export interface BranchChanges {
  base: string;
  /** The branch the worktree is on now; Claude may have switched. */
  head: string | null;
  ahead: number;
  behind: number;
  /** Tracked files changed and not committed. */
  uncommitted: number;
  files: FileChange[];
  commits: Commit[];
  /** origin/<branch>: null when it hasn't been pushed. */
  remote: { ahead: number; behind: number } | null;
  /** Suggested title and description for a pull request. */
  draft: { title: string; body: string };
}

/** One `git worktree list` entry, with what Workbench could learn about it. */
export interface WorktreeInfo {
  repoId: string;
  path: string;
  branch: string | null;
  head: string;
  /** The checkout itself, not an added worktree. */
  main: boolean;
  /** Its folder is gone; `git worktree prune` would drop it. */
  prunable: boolean;
  locked: boolean;
  /** Tracked files changed (untracked aren't counted); null when it couldn't be read. */
  changes: number | null;
  ahead: number | null;
  behind: number | null;
  /** In the base branch already, or its remote branch was deleted (usually after a merge). */
  merged: 'in-base' | 'remote-gone' | null;
  sparse: boolean;
  /** A Workbench session that works here. */
  sessionId: string | null;
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DIR = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\n]{1,200}$/;

/** "Fix the shop's prices!" → "fix-the-shops-prices", at most `max` characters, never empty. */
export function slugify(text: string, max = 40): string {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = s.length > max ? s.slice(0, max).replace(/-[^-]*$/, '') || s.slice(0, max) : s;
  return cut.replace(/-+$/g, '') || 'session';
}

/** `cfish/snap-123-fix-prices`, or `cfish/fix-prices` with no ticket. Always lowercase. */
export function branchName(prefix: string, ticket: string | null, title: string): string {
  const slug = slugify(title);
  const t = ticket ? ticket.toLowerCase() : null;
  const name = t && !slug.startsWith(t) ? `${t}-${slug}` : slug;
  return `${prefix.toLowerCase()}${name}`;
}

/** The folder a branch's worktree goes in: the branch without its prefix, under the repo's root. */
export function worktreePath(repo: Repo, branch: string): string {
  const root = repo.worktreeRoot.trim() || `${repo.path.replace(/\/+$/, '')}-worktrees`;
  const leaf = branch.startsWith(repo.branchPrefix.toLowerCase()) ? branch.slice(repo.branchPrefix.length) : branch;
  return `${root.replace(/\/+$/, '')}/${leaf.replace(/\//g, '-')}`;
}

export function isValidBranch(name: string): boolean {
  return (
    /^[a-z0-9][a-z0-9._/-]{0,199}$/.test(name) &&
    !/\.\.|\/\/|\/$|\.lock$|@\{|\/\.|\.$/.test(name)
  );
}

/** Folders for a sparse worktree: relative, no `..`, no duplicates, no trailing slash. */
export function cleanDirs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const d of raw) {
    if (typeof d !== 'string') continue;
    const dir = d.trim().replace(/\/+$/, '');
    if (DIR.test(dir) && !out.includes(dir)) out.push(dir);
  }
  return out.slice(0, 50);
}

function str(v: unknown, fallback: string, max = 500): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : fallback;
}

function normalizeRepo(raw: unknown): Repo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const path = str(r.path, '');
  if (!path.startsWith('/')) return null;
  const name = str(r.name, '', 60) || path.split('/').filter(Boolean).pop() || 'repo';
  const id = typeof r.id === 'string' && ID.test(r.id) ? r.id : slugify(name, 40);
  const presets = Array.isArray(r.presets)
    ? r.presets.flatMap((p) => {
        const o = (p ?? {}) as Record<string, unknown>;
        const n = str(o.name, '', 40);
        const dirs = cleanDirs(o.dirs);
        return n && dirs.length > 0 ? [{ name: n, dirs }] : [];
      })
    : [];
  const worktreeRoot = str(r.worktreeRoot, '');
  return {
    id,
    name,
    path: path.replace(/\/+$/, ''),
    projectId: str(r.projectId, '', 100),
    kind: r.kind === 'web' ? 'web' : 'unity',
    hostsWorktrees: r.hostsWorktrees !== false,
    factoryName: str(r.factoryName, '', 60),
    worktreeLimit: typeof r.worktreeLimit === 'number' && r.worktreeLimit >= 0 ? Math.min(Math.round(r.worktreeLimit), 20) : 0,
    test: str(r.test, '', 300),
    worktreeRoot: worktreeRoot.startsWith('/') ? worktreeRoot.replace(/\/+$/, '') : '',
    base: str(r.base, 'main', 100).replace(/^origin\//, '') || 'main',
    branchPrefix: str(r.branchPrefix, '', 40).toLowerCase().replace(/[^a-z0-9._/-]/g, ''),
    sparse: r.sparse === true,
    defaultDirs: cleanDirs(r.defaultDirs),
    presets,
    unityProject: cleanDirs([r.unityProject])[0] ?? '',
    serverProject: cleanDirs([r.serverProject])[0] ?? '',
    appUrl: cleanAppUrl(r.appUrl),
    agentBranch: r.agentBranch === 'current' ? 'current' : 'new',
    land: r.land === true,
    setup: str(r.setup, '', 300),
    queueInPlace: r.queueInPlace === true,
    queueWorktrees: r.queueWorktrees === true,
  };
}

export function normalizeAgentSettings(raw: unknown): AgentSettings {
  const d = defaultAgentSettings();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const repos: Repo[] = [];
  for (const x of Array.isArray(r.repos) ? r.repos : []) {
    const repo = normalizeRepo(x);
    if (repo && !repos.some((o) => o.id === repo.id)) repos.push(repo);
  }
  const chatFolder = str(r.chatFolder, '');
  return {
    repos: repos.slice(0, 20),
    permissionMode: MODES.find((m) => m === r.permissionMode) ?? d.permissionMode,
    chatFolder: chatFolder.startsWith('/') ? chatFolder.replace(/(.)\/+$/, '$1') : '',
    chatPermissionMode: MODES.find((m) => m === r.chatPermissionMode) ?? d.chatPermissionMode,
    daily: typeof r.daily === 'boolean' ? r.daily : d.daily,
    dailyAt: typeof r.dailyAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.dailyAt) ? r.dailyAt : d.dailyAt,
    planModel: typeof r.planModel === 'string' && /^[a-z0-9.[\]-]{2,60}$/i.test(r.planModel) ? r.planModel : d.planModel,
  };
}

/** What the session's Claude Code is told first. */
export function sessionPrompt(opts: {
  title: string;
  notes: string;
  tickets: { key: string; summary?: string; url?: string | null }[];
  /** What Jira says about them (description, newest comments), when it could be read. */
  details?: TicketDetails[];
  links: { label: string; url: string }[];
  repo: Repo;
  branch: string;
  worktree: string;
  dirs: string[];
  /** Working directly in the repo's checkout, not a worktree. */
  inPlace?: boolean;
  /** A work item: it runs unattended, without waiting for me (and lands itself, where its factory says to). */
  unattended?: boolean;
}): string {
  const lines = [`Work on: ${opts.title}`];
  if (opts.notes.trim()) lines.push('', 'Notes:', opts.notes.trim());
  const details = new Map((opts.details ?? []).map((d) => [d.key, d]));
  if (opts.tickets.length > 0) {
    lines.push('', 'Jira tickets:');
    for (const t of opts.tickets) {
      const d = details.get(t.key);
      lines.push(`- ${t.key}${(d?.summary ?? t.summary) ? `: ${d?.summary ?? t.summary}` : ''}${d ? ` [${d.issueType}, ${d.status}]` : ''}${t.url ? ` (${t.url})` : ''}`);
      if (d?.description) lines.push('  Description:', indent(clip(d.description, 4000), '    '));
      if (d && d.comments.length > 0) {
        lines.push(`  Newest comments:`);
        for (const c of d.comments) lines.push(`    ${c.author}, ${c.created}:`, indent(clip(c.text, 1000), '      '));
      }
    }
    if (opts.tickets.some((t) => !details.has(t.key))) lines.push('Read the ones without a description here with the Atlassian tools if you can.');
    lines.push(
      'When you have to ask me what the ticket wants (its requirements or acceptance criteria, not how to build it), then once I answer, record the question and my answer with the Workbench record_clarification tool: they go on the ticket as a comment, since they show where it wasn’t clear.',
    );
  }
  const kinds = { slack: [] as string[], confluence: [] as string[], pr: [] as string[], other: [] as string[] };
  for (const l of opts.links) {
    const line = `- ${l.label}: ${l.url}`;
    if (/^https:\/\/[a-z0-9.-]+\.slack\.com\/archives\//i.test(l.url)) kinds.slack.push(line);
    else if (/^https:\/\/[a-z0-9.-]+\.atlassian\.net\/wiki\//i.test(l.url)) kinds.confluence.push(line);
    else if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/i.test(l.url)) kinds.pr.push(line);
    else kinds.other.push(line);
  }
  if (kinds.slack.length) lines.push('', 'Slack threads this came from (read each whole thread with the Slack tools, slack_read_thread, before planning):', ...kinds.slack);
  if (kinds.confluence.length) lines.push('', 'Confluence pages (read them with the Atlassian tools):', ...kinds.confluence);
  if (kinds.pr.length) lines.push('', 'Pull requests (read them with `gh pr view <url>` and `gh pr diff <url>`):', ...kinds.pr);
  if (kinds.other.length) lines.push('', 'Links:', ...kinds.other);
  lines.push(
    '',
    opts.inPlace && opts.repo.agentBranch === 'current'
      ? `You're working directly in my ${opts.repo.name} checkout at ${opts.worktree} (not a worktree), on its branch ${opts.branch} as it is: there's no branch of your own, and one agent works here at a time.`
      : opts.inPlace
      ? `You're working directly in my ${opts.repo.name} checkout at ${opts.worktree} (not a worktree), on branch ${opts.branch}, made from origin/${opts.repo.base}.`
      : `You're in a git worktree of ${opts.repo.name} at ${opts.worktree}, on branch ${opts.branch}, made from origin/${opts.repo.base}.`,
  );
  if (!opts.inPlace && opts.repo.kind === 'unity' && opts.repo.unityProject) {
    lines.push(`This worktree is never opened in Unity, so don't use the Unity Editor or its MCP tools here (they'd act on my ${opts.repo.name} checkout, not this one). Check what you can with the code and tests; I move you to a checkout when it needs Unity.`);
  }
  if (opts.dirs.length > 0) {
    lines.push(
      `It's a sparse checkout: only ${opts.dirs.join(', ')} and the files at the root are here. If you need another folder, add it with \`git sparse-checkout add <folder>\` and say so.`,
    );
  }
  const land = !!opts.unattended && !opts.inPlace && opts.repo.land;
  lines.push(
    opts.inPlace && opts.repo.agentBranch === 'current'
      ? 'Work only inside this checkout. Commit (and push, if they say to) as the repo’s own instructions (CLAUDE.md) say.'
      : land
      ? `Work only inside this worktree. My ${opts.repo.name} checkout at ${opts.repo.path} is where I and my other chats work: don’t touch it.`
      : 'Commit only on this branch, and work only inside this worktree. Don’t push or open a pull request unless I ask.',
    '',
  );
  if (!opts.unattended) lines.push('Start by reading what’s relevant and telling me your plan, then wait for me to say go.');
  else {
    lines.push(
      'This is a work item, and it runs unattended: nobody is watching this session, so don’t tell me a plan and wait, and don’t ask me to say go. Read what’s relevant, make reasonable calls yourself, and do the work. Only if something truly blocks you (the brief contradicts itself, or it needs something only I have), stop and say what in a few lines.',
    );
    if (land) {
      const test = opts.repo.test.trim();
      lines.push(
        '',
        `When it’s done, land it on ${opts.repo.base} yourself:`,
        '1. Commit everything on this branch.',
        `2. \`git fetch origin ${opts.repo.base} && git rebase origin/${opts.repo.base}\`, fixing any conflicts (other work items land beside you).`,
        test ? `3. Run the tests: \`${test}\`. They must pass; fix what fails and commit.` : '3. Check it works as well as you can here.',
        `4. \`git push origin HEAD:${opts.repo.base}\`. If it’s refused because ${opts.repo.base} moved, go back to step 2.`,
        '5. Call the Workbench finish_work tool. It checks your work is on origin, marks the work item done, closes this session and removes this worktree, so it’s the last thing you do.',
        `If you can’t get the tests to pass, don’t push: commit what you have, say what fails, and stop.`,
      );
    } else lines.push('Commit on this branch as you go. When it’s done, say so in a few lines and what to check.');
  }
  return lines.join('\n');
}

/**
 * Standing rules for an agent working directly in a checkout of mine (each time Claude starts, so one
 * moved in from a worktree gets them on Resume): it's my checkout, and Unity may have it open.
 */
export function inPlaceRules(repo: Pick<Repo, 'name' | 'path' | 'unityProject'> & Partial<Pick<Repo, 'agentBranch'>>, branch: string): string {
  const shared = repo.agentBranch === 'current';
  const lines = [
    `You're working directly in my ${repo.name} checkout at ${repo.path}, on branch ${branch}: not a worktree of your own. It's the checkout I run and test in, so:`,
    `- Stay on ${branch}. Don't switch branches, stash, reset, or clean here: my editor and tools follow this checkout.`,
    shared ? `- ${branch} is the checkout's own branch, not one made for you: commit (and push) as the repo's own instructions say.` : '- Commit your work on the branch as you go, as you would in a worktree.',
    `- If earlier in this conversation you worked in a worktree of your own, it's gone: I moved you here, with your commits. Use paths under ${repo.path} from now on.`,
  ];
  if (repo.unityProject) {
    lines.push(
      `- The Unity project is ${repo.unityProject}, and my Unity Editor usually has it open. Check your changes in it instead of guessing: with Unity's \`unity\` CLI (\`unity command --project-path ${repo.unityProject} editor status\` says whether the Editor can take commands; the repo's AGENTS.md may say more), or a Unity MCP server if one is connected. For a prefab or component field, set it through the Editor where you can, or read it back through the Editor after editing the YAML: a property path that doesn't match is silently ignored.`,
      '- Unity reimports a changed file when its window is focused. Tell me if it needs a refresh or a domain reload, and close any prefab you edit by hand in Prefab Mode first.',
    );
  }
  return lines.join('\n');
}

const PR_STATES: readonly PrState[] = ['OPEN', 'CLOSED', 'MERGED'];

/** A pull request from `gh pr view --json number,url,title,state,isDraft`, or null if it isn't one. */
export function normalizePr(raw: unknown, checkedAt: string): PullRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const state = PR_STATES.find((x) => x === r.state);
  if (typeof r.number !== 'number' || !Number.isInteger(r.number) || typeof r.url !== 'string' || !/^https:\/\//.test(r.url) || !state) return null;
  return {
    number: r.number,
    url: r.url,
    title: typeof r.title === 'string' ? r.title.slice(0, 300) : '',
    state,
    draft: r.isDraft === true || r.draft === true,
    checkedAt: typeof r.checkedAt === 'string' ? r.checkedAt : checkedAt,
  };
}

/** A pull request's title and description from the session and its commits. */
export function prDraft(opts: { title: string; ticket: string | null; ticketUrl: string | null; commits: readonly Commit[] }): { title: string; body: string } {
  const title = opts.ticket && !opts.title.toUpperCase().startsWith(opts.ticket) ? `${opts.ticket}: ${opts.title}` : opts.title;
  const lines: string[] = [];
  if (opts.ticket) lines.push(opts.ticketUrl ? `Jira: [${opts.ticket}](${opts.ticketUrl})` : `Jira: ${opts.ticket}`, '');
  lines.push('## Changes', '');
  // Oldest first reads as the story of the branch.
  const commits = [...opts.commits].reverse();
  if (commits.length === 0) lines.push('- ');
  for (const c of commits.slice(0, 30)) lines.push(`- ${c.subject}`);
  if (commits.length > 30) lines.push(`- …and ${commits.length - 30} more`);
  return { title: title.slice(0, 250), body: lines.join('\n') };
}

/** What to ask the session's Claude when you want it to open the pull request itself. */
export function prRequest(s: Pick<Session, 'branch' | 'ticket'>, base: string): string {
  return [
    `Please commit anything left, push this branch (git push -u origin ${s.branch}), and open a draft pull request against ${base} with gh pr create --draft.`,
    `Write the title and description from the changes${s.ticket ? `; start the title with ${s.ticket} and link the Jira ticket in the description` : ''}.`,
    'Follow the repo’s pull request template if it has one. Tell me the link when it’s open.',
  ].join(' ');
}

/**
 * Whether an agent holds one of a checkout's worktrees (and so counts toward its factory's limit): not
 * one working in the checkout, parked, or failed, nor one that worked in the checkout itself and left it.
 */
export function holdsWorktree(s: Pick<Session, 'kind' | 'repoId' | 'inPlace' | 'parked' | 'status' | 'worktree'>, repoId: string, checkout?: string): boolean {
  return s.kind === 'agent' && s.repoId === repoId && !s.inPlace && !s.parked && s.status !== 'failed' && (!checkout || s.worktree.replace(/\/+$/, '') !== checkout.replace(/\/+$/, ''));
}

/** Done with it: its pull request is merged, or nothing on the branch is missing from the base. */
export function isMerged(s: Pick<Session, 'pr'>, changes: Pick<BranchChanges, 'ahead' | 'uncommitted'> | null): boolean {
  if (s.pr?.state === 'MERGED') return true;
  return changes !== null && changes.ahead === 0 && changes.uncommitted === 0;
}

/** What a chat is about: an initiative or task, with what's under it and linked to it. */
export interface ChatContext {
  kind: 'project' | 'initiative' | 'thread' | 'task';
  /** Its Workbench id, and what holds it, for the connector's add_item. */
  id?: string;
  parentRef?: { id: string; kind: 'project' | 'initiative' | 'thread' | 'task'; title: string } | null;
  title: string;
  status: string;
  due: string | null;
  notes: string;
  parent: string | null;
  children: { kind: 'project' | 'initiative' | 'thread' | 'task'; title: string; status: string; due: string | null }[];
  tickets: { key: string; summary?: string; status?: string; url?: string | null }[];
  links: { label: string; url: string }[];
  /** Its own folder (a project's, initiative's or thread's), when the chat runs there. */
  home?: string | null;
  /** Its simple tasks (its folder's tasks.md) as they stand. */
  tasks?: { done: boolean; text: string }[];
  /** The work items in its scope as they stand (its own, and those of what's inside it; `on` names the thread or initiative another is on), for writing them (add_work_item). */
  work?: { id: string; title: string; ticket: string | null; stage: string; status: string; on?: string | null }[];
  /** Its project's work items are Jira tickets (else its own). */
  jiraWork?: boolean;
}

/** The folder under ~/.claude/projects where Claude Code keeps the conversations it had in `folder`. */
export function claudeProjectDir(folder: string): string {
  return folder.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Whether an item has a chat of its own in the agent panel: a thread (to explore it), an initiative (to plan it), or a project (about it as a whole). */
export function hasOwnChat(kind: string): boolean {
  return kind === 'thread' || kind === 'initiative' || kind === 'project';
}

/** A work item's agent: the newest coding session (not a chat) started for it. */
export function workSession(sessions: readonly Session[], itemId: string): Session | null {
  const mine = sessions.filter((s) => s.kind !== 'chat' && s.itemId === itemId);
  return mine.length ? mine.reduce((a, b) => (b.createdAt > a.createdAt ? b : a)) : null;
}

/** A thread's or initiative's own chat (the one Explore or Plan made): the newest chat about it that isn't a day's thread. */
export function ownChat(sessions: readonly Session[], itemId: string): Session | null {
  const mine = sessions.filter((s) => s.kind === 'chat' && s.itemId === itemId && s.day === null);
  return mine.length ? mine.reduce((a, b) => (b.createdAt > a.createdAt ? b : a)) : null;
}

/** The title a chat gets when you don't give one: its item's, else the question's first line. */
export function chatTitle(title: string, question: string, context: Pick<ChatContext, 'title'> | null): string {
  const first = question.trim().split('\n')[0]!.trim();
  const cut = first.length > 80 ? `${first.slice(0, 80).replace(/\s+\S*$/, '')}…` : first;
  return (title.trim() || (context ? `Chat: ${context.title}` : '') || cut || 'Chat').replace(/\s+/g, ' ').slice(0, 200);
}

/** What a chat's Claude Code is told first. */
export function chatPrompt(o: { question: string; folder: string; context: ChatContext | null; notesAdded?: boolean }): string {
  const lines: string[] = [];
  const c = o.context;
  if (c) {
    lines.push(`We’re talking about my ${c.kind} “${c.title}” (${c.status}${c.due ? `, due ${c.due}` : ''}${c.parent ? `, under “${c.parent}”` : ''}).`);
    if (c.notes.trim()) lines.push('', 'My notes on it:', c.notes.trim());
    if (c.children.length > 0) {
      lines.push('', 'Under it:');
      for (const x of c.children) lines.push(`- ${x.kind.charAt(0).toUpperCase()}${x.kind.slice(1)}: ${x.title} (${x.status}${x.due ? `, due ${x.due}` : ''})`);
    }
    if (c.tickets.length > 0) {
      lines.push('', 'Jira tickets:');
      for (const t of c.tickets) lines.push(`- ${t.key}${t.summary ? `: ${t.summary}` : ''}${t.status ? ` [${t.status}]` : ''}${t.url ? ` (${t.url})` : ''}`);
      lines.push('Read them with the Atlassian tools when it helps.');
    }
    if (c.links.length > 0) {
      lines.push('', 'Links:');
      for (const l of c.links) lines.push(`- ${l.label}: ${l.url}`);
      if (c.links.some((l) => /claude\.ai\/.*artifact|\/artifacts?\//.test(l.url))) lines.push('Artifact links can be read and revised with the artifacts tools.');
    }
    lines.push('');
  }
  if (c?.home && c.home !== o.folder && o.notesAdded) {
    lines.push(`You’re in ${o.folder}, where its code is, and its own folder is ${c.home}. How to work in them is in your system prompt, which Workbench gives again each time this chat starts: if it and an earlier message disagree (a folder that moved, say), it wins.`);
  } else if (c?.home && c.home === o.folder) {
    lines.push(`You’re in its own folder, ${o.folder}. How to work in it is in your system prompt, which Workbench gives again each time this chat starts: if it and an earlier message disagree (a folder that moved, say), it wins.`);
  } else {
    lines.push(
      `This is a conversation, not a coding task. You’re in ${o.folder}; read code and files there as much as helps, but don’t change, commit or push anything unless I ask.`,
    );
  }
  lines.push('', o.question.trim() || (c ? 'Read up on it, then tell me in a few lines where it stands and wait for my question.' : 'Say hello in one line and wait for my question.'));
  return lines.join('\n');
}

/** How a chat about a project, initiative or thread keeps its tasks: its folder's tasks.md, as it stands. */
function taskRules(c: ChatContext, folder: string): string[] {
  const owner = `this ${c.kind}`;
  const tasks = c.tasks ?? [];
  const shown = tasks.slice(0, 40);
  return [
    `Tasks. ${cap(owner)}’s tasks are the file ${TASKS_FILE} in this folder (${folder}/${TASKS_FILE}). Workbench shows that file as ${owner}’s Tasks checklist, and picks up your edits straight away.`,
    `- One task per line, a checkbox and a short line saying what to do, under about 80 characters: \`- [ ] Buy an 8" chef’s knife\`. Done is \`- [x] Buy an 8" chef’s knife\`. Nothing else goes on the line: no dates, prices, links or notes. If a task needs detail (which model, why, a link), put that in a notes file here (say shopping-notes.md) and keep the line short.`,
    `- When I say "add it to my tasks", "my task list", "my to-dos", "remind me to…", "make me a checklist" or "a shopping list", I mean: add lines to ${TASKS_FILE}. Make the file if it isn’t there. Don’t write a separate list file instead, and don’t use a Workbench tool for it: there isn’t one, editing the file is how.`,
    `- Read ${TASKS_FILE} before you change it, and leave the lines you aren’t changing exactly as they are (Workbench finds a task by its text). Tick a task by changing [ ] to [x]; remove one by deleting its line. A heading or two to group them is fine.`,
    `- They’re ${owner}’s own: never put them on ${c.parentRef ? `“${c.parentRef.title}”` : 'what holds it'} or anywhere else.`,
    `- After you change the list, tell me in a line or two what you added, ticked or removed.`,
    tasks.length === 0
      ? `It has no tasks yet.`
      : `Its tasks when this chat started (read the file for the current list):\n${shown.map((t) => `${t.done ? '- [x]' : '- [ ]'} ${t.text}`).join('\n')}${tasks.length > shown.length ? `\n…and ${tasks.length - shown.length} more` : ''}`,
  ];
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The standing rules for a chat about a project, initiative or thread that runs in its folder: given to
 * Claude Code as an extra system prompt each time the chat starts or resumes, so they're current (its
 * folder now, how tasks work now) even in a conversation begun long ago.
 */
export function chatRules(c: ChatContext, folder: string, code?: { name: string; path: string } | null): string {
  const out: string[] = [`This chat belongs to my Workbench ${c.kind} “${c.title}”${c.id ? ` (id ${c.id})` : ''}${c.parentRef ? `, under “${c.parentRef.title}”` : ''}.`, ''];
  if (code) {
    out.push(
      `You’re running in my ${code.name} checkout, ${code.path}, where its code is: the repo’s own instructions (CLAUDE.md) and what you remember about it apply. Read code there as much as helps, but don’t change, commit or push it unless I ask.`,
      '',
    );
  }
  out.push(
    `${code ? `Its own folder is ${folder}, added to your working folders` : `You’re in its own folder, ${folder}`}: its about.md holds its details and notes, and the other files are what earlier work on it produced (folders with an about.md of their own are the items inside it). Read them first. This is a conversation, not a coding task, but when we work something out that’s worth keeping (notes, a plan, a summary of what we decided), save it here as a markdown file with a plain name. Don’t edit about.md’s frontmatter.`,
  );
  if (c.kind === 'initiative') {
    out.push(
      '',
      'This is the initiative’s planning chat. Its job is shaping the work: where the initiative stands, what’s missing, and how it splits into threads (each a line of work to explore) and smaller initiatives. Each thread has its own chat for exploring it in depth, so don’t dig into one here: read the about.md and notes in the folders below this one to see where they stand, and write here only planning notes and this initiative’s description.',
    );
  }
  if (c.kind === 'project') {
    out.push(
      '',
      'This is the project’s own chat, about the project as a whole: where it stands, what’s in it (its initiatives and threads, each with a chat of its own for its detail), what’s next, and how it’s set up. Read the about.md and notes in the folders below this one to see where things stand, and write here only notes about the project itself.',
      `When we turn up new work, don’t make folders yourself: use the workbench connector’s add_item to make a new item inside “${c.title}”${c.id ? ` (parentId ${c.id})` : ''}, with a short title and a description, and tell me what you made. A new item starts as a thread.`,
    );
  }
  if (c.kind === 'thread' || c.kind === 'initiative' || c.kind === 'project') {
    out.push(
      '',
      `Its description is the body of about.md, below the frontmatter: a few lines on what this ${c.kind} is and where it stands. Keep it current as that becomes clearer; leave the longer material in the other files.`,
    );
    if (c.id && c.kind !== 'project') {
      // An initiative's new work goes inside it; a thread's beside it, unless it's splitting this thread up.
      const beside = c.kind === 'thread' && c.parentRef && c.parentRef.kind !== 'project' ? c.parentRef : null;
      out.push(
        c.kind === 'initiative'
          ? `When we turn up separate work, don’t make folders yourself: use the workbench connector’s add_item to make a new item inside “${c.title}” (parentId ${c.id}), with a short title and a description, and tell me what you made. A new item starts as a thread.`
          : `When we turn up separate work, don’t make folders yourself: use the workbench connector’s add_item, with a short title and a description, and tell me what you made. Separate work goes beside this thread${beside ? `, inside “${beside.title}” (parentId ${beside.id})` : ' (in what holds it)'}. Only if we decide to split this thread into parts, add them inside it (parentId ${c.id}): it then becomes an initiative holding them.`,
      );
    }
  }
  if (c.kind === 'thread' || c.kind === 'initiative' || c.kind === 'project') out.push('', ...workRules(c));
  if (c.kind !== 'task') out.push('', ...artifactRules(c));
  if (c.kind !== 'task') out.push('', ...taskRules(c, folder));
  return out.join('\n');
}

/**
 * How a project's, initiative's or thread's chat turns what we worked out into work items: briefs an
 * agent starts from, marked ready to go (by the chat, with the user's yes, or by the user), after which
 * the work queue may start them. A chat writes the work in its own item and in everything inside it.
 */
function workRules(c: ChatContext): string[] {
  const work = c.work ?? [];
  const label = (w: NonNullable<ChatContext['work']>[number]) =>
    w.status !== 'open' ? 'done' : w.stage === 'ready' ? 'ready to go' : w.stage === 'doing' ? 'in progress' : c.jiraWork && !w.ticket ? 'draft, no ticket yet' : 'to do';
  return [
    `## Work items`,
    `Work items are the pieces of work that carry out a thread or initiative, each done by its own agent (a Claude Code session in the code, not this chat). Once we’ve worked something out and I want it built, write them with the workbench connector: add_work_item, one per piece an agent can finish in one session and I can review on its own.`,
    c.kind === 'project'
      ? `- From this project’s chat you write the work of any thread or initiative in it: give add_work_item its parentId (make the thread first with add_item if it’s new). update_item renames a thread or initiative or rewrites its description.`
      : `- They go on this ${c.kind} by default. You can also write them for a thread or initiative inside it (add_work_item’s parentId), and rename or redescribe those with update_item.`,
    `- Each has a short title (it becomes the ${c.jiraWork ? 'Jira ticket’s summary' : 'item’s name'}) and a brief: markdown its agent starts from with nothing else but this folder. Give the goal, what we decided and why, the approach, which files and artifacts here to read, what’s out of scope, and how to know it’s done (acceptance). Its agent also gets this ${c.kind}’s description and folder, so point at them rather than copying them.`,
    `- Write the longer material (a plan, a design) as files here first and point the briefs at them.`,
    `- Revise a brief with update_work_item as we change our minds; don’t make a second item for the same piece.`,
    c.jiraWork
      ? `- This project’s work items are Jira tickets. A new one is a draft until its ticket exists: when I say to, create it with create_ticket (I confirm each), or I press Create ticket on its card.`
      : `- This project tracks its own work: no Jira tickets.`,
    `- Ready to go means Workbench may start its agent by itself (when its project’s work queue is on, in an environment the queue may use). Mark one ready with mark_ready when I ask you to; I confirm each. Don’t mark one ready that I haven’t asked for, and a draft without its ticket can’t be.`,
    `- Work items aren’t tasks.md: those are my reminders; these are briefs for agents.`,
    work.length === 0
      ? `There are no work items in it yet.`
      : `Its work items when this chat started:\n${work.map((w) => `- ${w.title} (id ${w.id}${w.ticket ? `, ${w.ticket}` : ''}${w.on ? `, on “${w.on}”` : ''}): ${label(w)}`).join('\n')}`,
  ];
}

/** How a chat records what it makes outside its folder (a published artifact, a doc), so it shows on the item. */
function artifactRules(c: ChatContext): string[] {
  return [
    `## Recording artifacts`,
    `What you make that lives somewhere else is recorded in this folder’s ${ARTIFACTS_DIR}/, one markdown file each, and Workbench lists those records as this ${c.kind}’s artifacts.`,
    `- A claude.ai artifact you publish is recorded for you: Workbench writes ${ARTIFACTS_DIR}/<its-title>.md with its title and link as soon as it’s published. Then add a line or two below that file’s frontmatter saying what it is (don’t change its url).`,
    `- Anything else you make elsewhere (a Google Doc, a Confluence page), record yourself: write ${ARTIFACTS_DIR}/<plain-name>.md here, for example:`,
    '```',
    '---',
    'title: Kitchen budget',
    'url: https://docs.google.com/…',
    '---',
    'Starter, mid and upgrade tiers with prices.',
    '```',
    `- Keep a page where you publish it: don’t save a copy of its HTML here.`,
  ];
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function indent(s: string, pad: string): string {
  return s.split('\n').map((l) => `${pad}${l}`).join('\n');
}

/** The editor version in a Unity project's `ProjectSettings/ProjectVersion.txt`, like `6000.0.84f1`. */
export function unityVersionOf(text: string): string | null {
  const m = /^m_EditorVersion:\s*([0-9][0-9A-Za-z.]*)\s*$/m.exec(text);
  return m ? m[1]! : null;
}

/** Where Unity Hub installs an editor version. */
export function unityAppPath(version: string): string {
  return `/Applications/Unity/Hub/Editor/${version}/Unity.app`;
}
