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
  /** Jira couldn't find it, or you can't see it. */
  missing?: boolean;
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
