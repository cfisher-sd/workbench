// Jira as a feed: tickets assigned to you come into an inbox, and tickets linked to initiatives and tasks
// keep those items' status in sync. You work in Workbench; Jira is read, never shown as its own tab.

export type StatusCategory = 'new' | 'indeterminate' | 'done';

export interface JiraTicket {
  key: string;
  summary: string;
  status: string;
  category: StatusCategory;
  issueType: string;
  /** Where the type sits in Jira's hierarchy: -1 sub-task, 0 story/task/bug, 1 epic, 2+ above (initiative). */
  level: number;
  /** The parent ticket's key: a sub-task's story, a story's epic, an epic's initiative. */
  parent: string | null;
  assignee: string | null;
  /** Assigned to the signed-in user. */
  mine: boolean;
  updated: string;
  url: string;
  /** Jira's priority name ("High"); missing on tickets saved before it was read. */
  priority?: string | null;
  /** Jira's due date, YYYY-MM-DD. */
  due?: string | null;
  /** Jira couldn't find it, or you can't see it. */
  missing?: boolean;
}

/** A move a ticket can make from its status now. */
export interface JiraTransition {
  id: string;
  name: string;
  /** The status it lands in. */
  to: string;
  category: StatusCategory;
}

export interface JiraState {
  configured: boolean;
  /** Who the token signs in as, from the last good sync. */
  user: string | null;
  lastSync: string | null;
  syncing: boolean;
  error: string | null;
  /** Every ticket Workbench knows: assigned to you, or linked from an item. */
  tickets: Record<string, JiraTicket>;
  /** Assigned to you, not done, linked from no item, not dismissed. Newest first. */
  inbox: string[];
}

export interface JiraSettings {
  site: string;
  email: string;
  pollSeconds: number;
}

export const DEFAULT_JIRA_SITE = 'https://seconddinner.atlassian.net';

/** An https://<name>.atlassian.net site, without a trailing slash; else null. */
export function cleanSite(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(?:https:\/\/)?([a-z0-9-]+\.atlassian\.net)\/?$/i);
  return m ? `https://${m[1]!.toLowerCase()}` : null;
}

export function ticketUrl(site: string, key: string): string {
  return `${site}/browse/${key}`;
}

/** Fills fields added since a ticket was saved. */
export function normalizeTicket(t: JiraTicket): JiraTicket {
  return { ...t, level: typeof t.level === 'number' ? t.level : 0, parent: typeof t.parent === 'string' ? t.parent : null };
}

export function emptyJiraState(): JiraState {
  return { configured: false, user: null, lastSync: null, syncing: false, error: null, tickets: {}, inbox: [] };
}

/** A ticket to make in Jira from a task or initiative. */
export interface NewTicket {
  project: string;
  issueType: string;
  summary: string;
  description: string;
  /** The epic (or story, for a sub-task) it goes under. */
  parent: string | null;
  assignToMe: boolean;
}

export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;
export const TICKET_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d+$/;

/** "SNAP-12" → "SNAP". */
export function projectOf(key: string): string {
  return key.replace(/-\d+$/, '');
}

/**
 * Where a new ticket for an item probably goes: under the nearest epic linked on it or above it, in that
 * epic's project; else the project of the nearest linked ticket; else the project most of your tickets
 * are in. A project or initiative suggests an Epic, a thread or task a Task.
 */
export function ticketDefaults(
  path: readonly { kind: 'project' | 'initiative' | 'thread' | 'task'; links: readonly { type: string; key?: string }[] }[],
  tickets: Record<string, Pick<JiraTicket, 'level' | 'mine'>>,
): { project: string | null; parent: string | null; issueType: string } {
  const self = path[path.length - 1];
  const issueType = self?.kind === 'initiative' || self?.kind === 'project' ? 'Epic' : 'Task';
  let project: string | null = null;
  // Nearest first: the item, then its parent, and so on up. An epic doesn't go under another epic.
  for (let i = path.length - 1; i >= 0; i--) {
    const keys = path[i]!.links.flatMap((l) => (l.type === 'jira' && l.key ? [l.key] : []));
    const epic = issueType === 'Epic' ? undefined : keys.find((k) => tickets[k]?.level === 1);
    if (epic) return { project: projectOf(epic), parent: epic, issueType };
    project ??= keys[0] ? projectOf(keys[0]) : null;
  }
  if (!project) {
    const counts = new Map<string, number>();
    for (const [k, t] of Object.entries(tickets)) if (t.mine) counts.set(projectOf(k), (counts.get(projectOf(k)) ?? 0) + 1);
    project = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  return { project, parent: null, issueType };
}

/** A ticket's words, for an agent's first prompt. */
export interface TicketDetails {
  key: string;
  summary: string;
  status: string;
  issueType: string;
  url: string | null;
  description: string;
  /** The newest few, oldest first. */
  comments: { author: string; created: string; text: string }[];
}

/**
 * Atlassian Document Format as plain text: paragraphs and headings on their own lines, list items with a
 * dash, code blocks fenced, mentions and links as their text. Anything unknown gives its children's text.
 */
export function adfToText(node: unknown): string {
  const out: string[] = [];
  const walk = (n: unknown, prefix: string): string => {
    if (!n || typeof n !== 'object') return '';
    const o = n as { type?: unknown; text?: unknown; content?: unknown; attrs?: Record<string, unknown> };
    const kids = Array.isArray(o.content) ? o.content : [];
    const inline = () => kids.map((k) => walk(k, prefix)).join('');
    switch (o.type) {
      case 'text':
        return typeof o.text === 'string' ? o.text : '';
      case 'hardBreak':
        return '\n';
      case 'mention':
        return typeof o.attrs?.text === 'string' ? o.attrs.text : '@someone';
      case 'emoji':
        return typeof o.attrs?.text === 'string' ? o.attrs.text : '';
      case 'inlineCard':
      case 'blockCard':
        return typeof o.attrs?.url === 'string' ? o.attrs.url : '';
      case 'paragraph':
      case 'heading':
        return `${inline()}\n`;
      case 'codeBlock':
        return `\`\`\`\n${inline()}\n\`\`\`\n`;
      case 'bulletList':
      case 'orderedList':
        return kids.map((k, i) => `${o.type === 'orderedList' ? `${i + 1}.` : '-'} ${walk(k, `${prefix}  `).trim().replace(/\n/g, `\n${prefix}  `)}`).join('\n') + '\n';
      case 'listItem':
        return kids.map((k) => walk(k, prefix)).join('');
      default:
        return kids.map((k) => walk(k, prefix)).join('');
    }
  };
  out.push(walk(node, ''));
  return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * The move that starts work on a ticket: into an In Progress status. Prefers one named "In Progress",
 * then any into an in-progress status; none if the workflow has no such move from where it is.
 */
/**
 * The move that sends a ticket to code review once its pull request is up: an in-progress-category move
 * to a status named for review ("Ready For Review", "In Review", "Code Review"), the readiest first.
 */
export function reviewTransition(ts: readonly JiraTransition[]): JiraTransition | null {
  const review = ts.filter((t) => t.category === 'indeterminate' && (/\breview\b/i.test(t.to) || /\breview\b/i.test(t.name)));
  return review.find((t) => /^ready for review$/i.test(t.to.trim())) ?? review.find((t) => /\breview\b/i.test(t.to)) ?? review[0] ?? null;
}

export function startTransition(ts: readonly JiraTransition[]): JiraTransition | null {
  const going = ts.filter((t) => t.category === 'indeterminate');
  return going.find((t) => /^in progress$/i.test(t.to.trim())) ?? going.find((t) => /^in progress$/i.test(t.name.trim())) ?? going[0] ?? null;
}
