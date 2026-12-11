// Jira Cloud's REST API with your email and an API token (Basic auth). Read-only: Workbench searches and
// reads issues, and never changes anything in Jira.

import { adfToText, emptyJiraState, normalizeTicket, ticketUrl, type JiraState, type JiraTicket, type JiraTransition, type NewTicket, type StatusCategory, type TicketDetails } from '../../shared/jira.ts';
import { artifactKeys, inboxKeys, linkedKeys, syncItems } from '../../shared/jiraSync.ts';
import type { Settings } from '../../shared/settings.ts';
import { Backoff } from './google.ts';
import type { ItemStore } from './items.ts';
import type { SecretStore } from './secrets.ts';
import type { Db } from './db.ts';

/** Keychain account for the Atlassian API token. */
export const ATLASSIAN_TOKEN = 'atlassian-token';

const FIELDS = ['summary', 'status', 'issuetype', 'assignee', 'updated', 'parent', 'priority', 'duedate'];
/** How far up the hierarchy to fetch parents: sub-task → story → epic → initiative. */
const ANCESTOR_DEPTH = 3;
const ASSIGNED_JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';
const MAX_ASSIGNED = 300;
const BATCH = 50;

export class JiraNotConfigured extends Error {}

interface ApiIssue {
  key?: string;
  fields?: {
    summary?: string;
    updated?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    issuetype?: { name?: string; subtask?: boolean; hierarchyLevel?: number };
    parent?: { key?: string };
    assignee?: { accountId?: string; displayName?: string } | null;
    priority?: { name?: string } | null;
    duedate?: string | null;
  };
}

function category(key: string | undefined): StatusCategory {
  return key === 'done' ? 'done' : key === 'indeterminate' ? 'indeterminate' : 'new';
}

export function mapIssue(issue: ApiIssue, site: string, myAccountId: string | null): JiraTicket | null {
  if (!issue.key) return null;
  const f = issue.fields ?? {};
  return {
    key: issue.key,
    summary: (f.summary ?? '').slice(0, 300) || issue.key,
    status: f.status?.name ?? 'Unknown',
    category: category(f.status?.statusCategory?.key),
    issueType: f.issuetype?.name ?? 'Issue',
    level: typeof f.issuetype?.hierarchyLevel === 'number' ? f.issuetype.hierarchyLevel : f.issuetype?.subtask ? -1 : 0,
    parent: f.parent?.key ?? null,
    assignee: f.assignee?.displayName ?? null,
    mine: myAccountId !== null && f.assignee?.accountId === myAccountId,
    updated: f.updated ? new Date(f.updated).toISOString() : new Date(0).toISOString(),
    url: ticketUrl(site, issue.key),
    priority: f.priority?.name ?? null,
    due: typeof f.duedate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f.duedate) ? f.duedate : null,
  };
}

/** Plain text as Atlassian Document Format: a paragraph per blank-line block, line breaks kept. */
export function adf(text: string): object {
  const blocks = text.trim().split(/\n\s*\n/);
  return {
    type: 'doc',
    version: 1,
    content: blocks.map((b) => ({
      type: 'paragraph',
      content: b.split('\n').flatMap((line, i) => [...(i > 0 ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]),
    })),
  };
}

/** One signed-in client. Errors never include the token. */
export class JiraClient {
  private readonly site: string;
  private readonly auth: string;
  private readonly fetchImpl: typeof fetch;

  constructor(site: string, email: string, token: string, fetchImpl: typeof fetch = fetch) {
    this.site = site;
    this.auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
    this.fetchImpl = fetchImpl;
  }

  private async call(method: 'GET' | 'POST' | 'PUT', pathname: string, body?: unknown): Promise<Response> {
    return this.fetchImpl(`${this.site}${pathname}`, {
      method,
      headers: { Authorization: this.auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  }

  private async fail(res: Response): Promise<never> {
    const text = await res.text().catch(() => '');
    let detail = '';
    try {
      const j = JSON.parse(text) as { errorMessages?: string[]; message?: string };
      detail = j.errorMessages?.join(' ') || j.message || '';
    } catch {
      // Not JSON: the status says enough.
    }
    if (res.status === 401) throw new Error('Jira refused the email and API token (401). Check both in Settings → Integrations.');
    if (res.status === 429) throw Object.assign(new Error('Jira is rate-limiting Workbench.'), { retryAfter: res.headers.get('retry-after'), rateLimited: true });
    throw Object.assign(new Error(`Jira returned ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`), { status: res.status });
  }

  async myself(): Promise<{ accountId: string; displayName: string }> {
    const res = await this.call('GET', '/rest/api/3/myself');
    if (!res.ok) await this.fail(res);
    const j = (await res.json()) as { accountId?: string; displayName?: string };
    return { accountId: j.accountId ?? '', displayName: j.displayName ?? 'you' };
  }

  /** Every issue a JQL finds, up to `max`, through the enhanced search's page tokens. */
  async search(jql: string, me: string | null, max: number): Promise<JiraTicket[]> {
    const out: JiraTicket[] = [];
    let nextPageToken: string | undefined;
    while (out.length < max) {
      const res = await this.call('POST', '/rest/api/3/search/jql', { jql, fields: FIELDS, maxResults: Math.min(100, max - out.length), ...(nextPageToken ? { nextPageToken } : {}) });
      if (!res.ok) await this.fail(res);
      const j = (await res.json()) as { issues?: ApiIssue[]; nextPageToken?: string; isLast?: boolean };
      for (const i of j.issues ?? []) {
        const t = mapIssue(i, this.site, me);
        if (t) out.push(t);
      }
      nextPageToken = j.nextPageToken;
      if (!nextPageToken || j.isLast) break;
    }
    return out;
  }

  /** The issue types a project can create, highest in the hierarchy first. */
  async issueTypes(project: string): Promise<{ name: string; subtask: boolean; level: number }[]> {
    const res = await this.call('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes?maxResults=50`);
    if (!res.ok) await this.fail(res);
    const j = (await res.json()) as { issueTypes?: unknown[]; values?: unknown[] };
    return (j.issueTypes ?? j.values ?? [])
      .flatMap((x) => {
        const t = (x ?? {}) as { name?: unknown; subtask?: unknown; hierarchyLevel?: unknown };
        return typeof t.name === 'string' ? [{ name: t.name, subtask: t.subtask === true, level: typeof t.hierarchyLevel === 'number' ? t.hierarchyLevel : t.subtask === true ? -1 : 0 }] : [];
      })
      .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
  }

  /** Makes an issue; its key. */
  async create(t: NewTicket, me: string): Promise<string> {
    const fields: Record<string, unknown> = {
      project: { key: t.project },
      issuetype: { name: t.issueType },
      summary: t.summary,
      ...(t.description.trim() ? { description: adf(t.description) } : {}),
      ...(t.parent ? { parent: { key: t.parent } } : {}),
      ...(t.assignToMe && me ? { assignee: { accountId: me } } : {}),
    };
    const res = await this.call('POST', '/rest/api/3/issue', { fields });
    if (!res.ok) await this.fail(res);
    const j = (await res.json()) as { key?: unknown };
    if (typeof j.key !== 'string') throw new Error('Jira made the ticket but didn’t say its key.');
    return j.key;
  }

  /** A ticket's description and newest comments, as plain text; null when Jira can't find it. */
  async details(key: string): Promise<TicketDetails | null> {
    const res = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,issuetype,description,comment`);
    if (res.status === 404) return null;
    if (!res.ok) await this.fail(res);
    const j = (await res.json()) as { key?: string; fields?: { summary?: string; status?: { name?: string }; issuetype?: { name?: string }; description?: unknown; comment?: { comments?: unknown[] } } };
    const f = j.fields ?? {};
    const comments = (f.comment?.comments ?? []).slice(-5).flatMap((c) => {
      const o = (c ?? {}) as { author?: { displayName?: string }; created?: string; body?: unknown };
      const text = adfToText(o.body);
      return text ? [{ author: o.author?.displayName ?? 'someone', created: (o.created ?? '').slice(0, 10), text }] : [];
    });
    return {
      key: j.key ?? key,
      summary: f.summary ?? '',
      status: f.status?.name ?? '',
      issueType: f.issuetype?.name ?? '',
      url: `${this.site}/browse/${j.key ?? key}`,
      description: adfToText(f.description),
      comments,
    };
  }

  /** Where the issue can move from its status now. */
  async transitions(key: string): Promise<JiraTransition[]> {
    const res = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
    if (!res.ok) await this.fail(res);
    const j = (await res.json()) as { transitions?: unknown[] };
    return (j.transitions ?? []).flatMap((x) => {
      const t = (x ?? {}) as { id?: unknown; name?: unknown; to?: { name?: unknown; statusCategory?: { key?: unknown } } };
      if (typeof t.id !== 'string' || typeof t.name !== 'string') return [];
      const cat = t.to?.statusCategory?.key;
      return [{ id: t.id, name: t.name, to: typeof t.to?.name === 'string' ? t.to.name : t.name, category: cat === 'done' ? 'done' : cat === 'indeterminate' ? 'indeterminate' : 'new' } satisfies JiraTransition];
    });
  }

  async transition(key: string, id: string): Promise<void> {
    const res = await this.call('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { transition: { id } });
    if (!res.ok) await this.fail(res);
  }

  async comment(key: string, text: string): Promise<void> {
    await this.commentDoc(key, adf(text));
  }

  /** A comment already in Atlassian Document Format. */
  async commentDoc(key: string, body: object): Promise<void> {
    const res = await this.call('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body });
    if (!res.ok) await this.fail(res);
  }

  /** The description as Jira keeps it (an ADF document), or null when it has none. */
  async description(key: string): Promise<unknown> {
    const res = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=description`);
    if (!res.ok) await this.fail(res);
    return ((await res.json()) as { fields?: { description?: unknown } }).fields?.description ?? null;
  }

  async setDescription(key: string, doc: object): Promise<void> {
    const res = await this.call('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, { fields: { description: doc } });
    if (!res.ok) await this.fail(res);
  }

  /** One issue, or null when Jira can't find it or you can't see it. */
  async issue(key: string, me: string | null): Promise<JiraTicket | null> {
    const res = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${FIELDS.join(',')}`);
    if (res.status === 404) return null;
    if (!res.ok) await this.fail(res);
    return mapIssue((await res.json()) as ApiIssue, this.site, me);
  }

  /** Issues by key. A batch Jira refuses (one key no longer exists) is read one by one. */
  async issues(keys: readonly string[], me: string | null): Promise<{ found: JiraTicket[]; missing: string[] }> {
    const found: JiraTicket[] = [];
    const missing: string[] = [];
    for (let i = 0; i < keys.length; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
      try {
        const got = await this.search(`key in (${batch.join(',')})`, me, batch.length);
        found.push(...got);
        const seen = new Set(got.map((t) => t.key));
        missing.push(...batch.filter((k) => !seen.has(k)));
      } catch (err) {
        if ((err as { status?: number }).status !== 400) throw err;
        for (const key of batch) {
          const t = await this.issue(key, me);
          if (t) found.push(t);
          else missing.push(key);
        }
      }
    }
    return { found, missing };
  }
}

/**
 * Polls Jira: the tickets assigned to you that aren't done, and every ticket an item links. Then it
 * moves linked items (see syncItems) and works out the inbox. Tickets and dismissals are kept in
 * the jira_tickets table, so a reopen that happens while Workbench is off is still seen.
 */
export class JiraService {
  private state: JiraState = emptyJiraState();
  private dismissed = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;
  private readonly backoff = new Backoff();
  private readonly deps: {
    db: Db;
    settings: () => Settings;
    secrets: SecretStore;
    items: ItemStore;
    onChange: (s: JiraState) => void;
    fetchImpl?: typeof fetch;
    now?: () => Date;
  };

  constructor(deps: JiraService['deps']) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async load(): Promise<void> {
    const db = this.deps.db;
    for (const row of db.all<{ key: string; data: string }>('SELECT key, data FROM jira_tickets')) {
      try {
        this.state.tickets[row.key] = normalizeTicket(JSON.parse(row.data) as JiraTicket);
      } catch {
        // A bad row is refetched on the next sync.
      }
    }
    for (const row of db.all<{ key: string; at: string }>('SELECT key, at FROM jira_dismissed')) this.dismissed.set(row.key, row.at);
    this.state.configured = await this.configured();
    this.recomputeInbox();
  }

  get(): JiraState {
    return this.state;
  }

  async configured(): Promise<boolean> {
    return this.deps.settings().jira.email !== '' && (await this.deps.secrets.get(ATLASSIAN_TOKEN)) !== null;
  }

  private async client(): Promise<JiraClient> {
    const { site, email } = this.deps.settings().jira;
    const token = await this.deps.secrets.get(ATLASSIAN_TOKEN);
    if (!email || !token) throw new JiraNotConfigured('Add your Jira email and API token in Settings → Integrations.');
    return new JiraClient(site, email, token, this.deps.fetchImpl);
  }

  /** Checks the email and token without syncing. */
  async test(): Promise<string> {
    const me = await (await this.client()).myself();
    const assigned = await (await this.client()).search(ASSIGNED_JQL, me.accountId, 100);
    return `Signed in to Jira as ${me.displayName}. ${assigned.length} open ticket${assigned.length === 1 ? '' : 's'} assigned to you.`;
  }

  sync(): Promise<void> {
    this.inflight ??= this.doSync().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doSync(): Promise<void> {
    if (!(await this.configured())) {
      this.set({ configured: false, error: null, syncing: false });
      return;
    }
    if (this.backoff.active()) return;
    this.set({ configured: true, syncing: true });
    try {
      const client = await this.client();
      const me = await client.myself();
      const assigned = await client.search(ASSIGNED_JQL, me.accountId, MAX_ASSIGNED);
      const assignedKeys = new Set(assigned.map((t) => t.key));
      const list = this.deps.items.list();
      // Tickets items link, and tickets their artifacts point at (to show their names).
      const linked = [...new Set([...linkedKeys(list), ...artifactKeys(list)])].filter((k) => !assignedKeys.has(k));
      const { found, missing } = await client.issues(linked, me.accountId);

      const previous = this.state.tickets;
      const tickets: Record<string, JiraTicket> = {};
      for (const t of [...assigned, ...found]) tickets[t.key] = t;
      for (const key of missing) {
        const old = previous[key];
        tickets[key] = old ? { ...old, missing: true } : { key, summary: key, status: 'Not found', category: 'new', issueType: 'Issue', level: 0, parent: null, assignee: null, mine: false, updated: new Date(0).toISOString(), url: `${this.deps.settings().jira.site}/browse/${key}`, missing: true };
      }
      // Parents up the hierarchy, so Auto-sort can place a ticket by its story, epic or initiative.
      for (let depth = 0; depth < ANCESTOR_DEPTH; depth++) {
        const need = [...new Set(Object.values(tickets).flatMap((t) => (t.parent && !tickets[t.parent] ? [t.parent] : [])))];
        if (need.length === 0) break;
        for (const t of (await client.issues(need, me.accountId)).found) tickets[t.key] = t;
      }
      // A dismissal lasts while the ticket stays assigned to you and open; if it leaves and comes back, it's new.
      for (const key of [...this.dismissed.keys()]) if (!assignedKeys.has(key)) this.dismissed.delete(key);

      await this.deps.items.replace((items) => syncItems(items, tickets, previous, this.now()));
      this.backoff.clear();
      this.state = { ...this.state, tickets, user: me.displayName, lastSync: this.now().toISOString(), error: null, syncing: false };
      this.recomputeInbox();
      await this.save();
    } catch (err) {
      const e = err as Error & { rateLimited?: boolean; retryAfter?: string | null };
      let message = e instanceof JiraNotConfigured ? e.message : e.message || String(err);
      if (e.rateLimited) {
        const until = this.backoff.limited(Date.now(), e.retryAfter ?? null, this.deps.settings().jira.pollSeconds * 1000);
        message = `Jira is rate-limiting Workbench until ${new Date(until).toLocaleTimeString()}.`;
      }
      this.set({ error: message, syncing: false });
    }
  }

  async issueTypes(project: string): Promise<{ name: string; subtask: boolean; level: number }[]> {
    return (await this.client()).issueTypes(project);
  }

  /** Makes a ticket in Jira and keeps it, so the item it's linked to follows it from now on. */
  async create(t: NewTicket): Promise<JiraTicket> {
    const client = await this.client();
    const me = await client.myself();
    const key = await client.create(t, me.accountId);
    const site = this.deps.settings().jira.site;
    const ticket = (await client.issue(key, me.accountId)) ?? { key, summary: t.summary, status: 'To Do', category: 'new', issueType: t.issueType, level: 0, parent: t.parent, assignee: t.assignToMe ? me.displayName : null, mine: t.assignToMe, updated: this.now().toISOString(), url: `${site}/browse/${key}` };
    this.state = { ...this.state, tickets: { ...this.state.tickets, [key]: ticket } };
    await this.save();
    this.deps.onChange(this.state);
    return ticket;
  }

  async transitions(key: string): Promise<JiraTransition[]> {
    return (await this.client()).transitions(key);
  }

  /**
   * Details for each ticket, for an agent's first prompt; nothing for one that fails. Gives up after
   * `timeoutMs` so starting a session never waits long on Jira.
   */
  async details(keys: readonly string[], timeoutMs = 8000): Promise<TicketDetails[]> {
    if (keys.length === 0 || !(await this.configured())) return [];
    const client = await this.client();
    const all = Promise.all(keys.slice(0, 5).map((k) => client.details(k).catch(() => null)));
    const timeout = new Promise<null[]>((r) => setTimeout(() => r([]), timeoutMs).unref());
    const got: (TicketDetails | null)[] = await Promise.race([all, timeout]);
    return got.filter((d): d is TicketDetails => d !== null);
  }

  /** Moves a ticket, then reads it back so its status here is Jira's. */
  async transition(key: string, id: string): Promise<JiraTicket | null> {
    await (await this.client()).transition(key, id);
    return this.fresh(key);
  }

  /** A ticket as Jira has it now (kept here too); null if Jira can't find it. */
  async fresh(key: string): Promise<JiraTicket | null> {
    const client = await this.client();
    const me = await client.myself();
    const t = await client.issue(key, me.accountId);
    if (t) {
      this.state = { ...this.state, tickets: { ...this.state.tickets, [key]: t } };
      await this.save();
      this.deps.onChange(this.state);
    }
    return t;
  }

  async comment(key: string, text: string): Promise<void> {
    await (await this.client()).comment(key, text);
  }

  async commentDoc(key: string, body: object): Promise<void> {
    await (await this.client()).commentDoc(key, body);
  }

  async description(key: string): Promise<unknown> {
    return (await this.client()).description(key);
  }

  async setDescription(key: string, doc: object): Promise<void> {
    await (await this.client()).setDescription(key, doc);
  }

  /** Items changed (a link added or removed): the inbox may change without asking Jira. */
  itemsChanged(): void {
    const before = this.state.inbox.join();
    this.recomputeInbox();
    if (this.state.inbox.join() !== before) this.deps.onChange(this.state);
  }

  async dismiss(key: string): Promise<void> {
    if (!this.state.tickets[key]) throw new Error('Workbench doesn’t know that ticket.');
    this.dismissed.set(key, this.now().toISOString());
    this.recomputeInbox();
    this.deps.onChange(this.state);
    await this.save();
  }

  /** Forgets the token and the tickets. */
  async disconnect(): Promise<void> {
    await this.deps.secrets.delete(ATLASSIAN_TOKEN);
    this.dismissed.clear();
    this.state = emptyJiraState();
    this.deps.onChange(this.state);
    await this.save();
  }

  start(): void {
    const loop = () => {
      void this.sync().finally(() => {
        this.timer = setTimeout(loop, this.deps.settings().jira.pollSeconds * 1000);
      });
    };
    loop();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private recomputeInbox(): void {
    this.state = { ...this.state, inbox: inboxKeys(this.state.tickets, this.deps.items.list(), new Set(this.dismissed.keys())) };
  }

  private set(patch: Partial<JiraState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onChange(this.state);
  }

  private save(): Promise<void> {
    const db = this.deps.db;
    db.tx(() => {
      db.run('DELETE FROM jira_tickets');
      for (const t of Object.values(this.state.tickets)) db.run('INSERT INTO jira_tickets (key, data) VALUES (?, ?)', t.key, JSON.stringify(t));
      db.run('DELETE FROM jira_dismissed');
      for (const [key, at] of this.dismissed) db.run('INSERT INTO jira_dismissed (key, at) VALUES (?, ?)', key, at);
    });
    return Promise.resolve();
  }
}
