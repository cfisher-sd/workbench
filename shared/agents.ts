// Agents: Claude Code sessions, each in its own git worktree made from a host checkout. Repos and their
// worktree rules live in settings; sessions in the database. Pure helpers here; git and processes are
// the server's.

export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'manual';

export interface SparsePreset {
  name: string;
  dirs: string[];
}

export interface Repo {
  id: string;
  name: string;
  /** A full checkout. */
  path: string;
  /** New session worktrees are made from this checkout. Off: its worktrees are only listed. */
  hostsWorktrees: boolean;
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
}

export interface AgentSettings {
  repos: Repo[];
  permissionMode: PermissionMode;
}

export function defaultAgentSettings(): AgentSettings {
  return { repos: [], permissionMode: 'default' };
}

export type SessionStatus = 'creating' | 'ready' | 'failed';

/** What Claude is doing, from its hooks, while its terminal runs. Null while it waits at the prompt (a resume). */
export type Activity = 'working' | 'needs-you' | 'idle';

export interface Session {
  id: string;
  /** Claude Code's session id: the first open starts it with this id, later ones resume it. */
  claudeId: string;
  title: string;
  repoId: string;
  branch: string;
  worktree: string;
  /** Sparse folders, or empty for a full worktree. */
  dirs: string[];
  /** The initiative or task it's for, if any. */
  itemId: string | null;
  /** The Workshop item it's for, if any. */
  workItemId: string | null;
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
    hostsWorktrees: r.hostsWorktrees !== false,
    worktreeRoot: worktreeRoot.startsWith('/') ? worktreeRoot.replace(/\/+$/, '') : '',
    base: str(r.base, 'main', 100).replace(/^origin\//, '') || 'main',
    branchPrefix: str(r.branchPrefix, '', 40).toLowerCase().replace(/[^a-z0-9._/-]/g, ''),
    sparse: r.sparse === true,
    defaultDirs: cleanDirs(r.defaultDirs),
    presets,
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
  return {
    repos: repos.slice(0, 20),
    permissionMode: (['default', 'acceptEdits', 'auto', 'manual'] as const).find((m) => m === r.permissionMode) ?? d.permissionMode,
  };
}

/** What the session's Claude Code is told first. */
export function sessionPrompt(opts: {
  title: string;
  notes: string;
  tickets: { key: string; summary?: string; url?: string | null }[];
  links: { label: string; url: string }[];
  repo: Repo;
  branch: string;
  worktree: string;
  dirs: string[];
}): string {
  const lines = [`Work on: ${opts.title}`];
  if (opts.notes.trim()) lines.push('', 'Notes:', opts.notes.trim());
  if (opts.tickets.length > 0) {
    lines.push('', 'Jira tickets:');
    for (const t of opts.tickets) lines.push(`- ${t.key}${t.summary ? `: ${t.summary}` : ''}${t.url ? ` (${t.url})` : ''}`);
    lines.push('Read them with the Atlassian tools if you can.');
  }
  if (opts.links.length > 0) {
    lines.push('', 'Links:');
    for (const l of opts.links) lines.push(`- ${l.label}: ${l.url}`);
  }
  lines.push('', `You're in a git worktree of ${opts.repo.name} at ${opts.worktree}, on branch ${opts.branch}, made from origin/${opts.repo.base}.`);
  if (opts.dirs.length > 0) {
    lines.push(
      `It's a sparse checkout: only ${opts.dirs.join(', ')} and the files at the root are here. If you need another folder, add it with \`git sparse-checkout add <folder>\` and say so.`,
    );
  }
  lines.push(
    'Commit only on this branch, and work only inside this worktree. Don’t push or open a pull request unless I ask.',
    '',
    'Start by reading what’s relevant and telling me your plan, then wait for me to say go.',
  );
  return lines.join('\n');
}
