// The Workbench connector: an MCP server each Claude session Workbench starts gets, so it can look through
// your tasks and initiatives, propose tasks (which wait for you on the Assistant tab) and, from a chat,
// start an agent session. Claude runs `mcpShim.ts`, which passes every JSON-RPC message to
// POST /api/mcp/:sessionId with the session's token; this file answers them.
//
// What it can't do: delete or close an item. Adding a thread or initiative (add_item) runs without
// asking: it only makes a folder, which Delete takes away again. A project's, initiative's or thread's
// chat also writes the work under it (its scope: itself and everything inside it): work items
// (add_work_item, update_work_item) and the titles and descriptions of its threads and initiatives
// (update_item), without asking. Marking a work item ready to go (mark_ready), starting an agent and
// creating a Jira ticket ask you in the chat first (the session's settings list them under "ask", which
// outranks any "don't ask again" you give): ready is what lets the work queue start an agent unattended.

import type { Session } from '../../shared/agents.ts';
import { findItems, type Proposal } from '../../shared/proposals.ts';
import { cleanClarification } from '../../shared/ticketNotes.ts';

export const SERVER_NAME = 'workbench';
/** Run without asking. */
export const READ_TOOLS = ['find_items', 'propose_tasks', 'add_item', 'record_clarification', 'add_work_item', 'update_work_item', 'update_item', 'finish_work'] as const;
/** Always asked about, every time. */
export const ASK_TOOLS = ['start_agent', 'create_ticket', 'mark_ready'] as const;
export const toolId = (name: string) => `mcp__${SERVER_NAME}__${name}`;

export interface McpDeps {
  items: () => Parameters<typeof findItems>[0];
  propose: (session: Session, summary: string, tasks: unknown[]) => Promise<Proposal>;
  repos: () => { id: string; name: string }[];
  startAgent: (input: { repoId: string; itemId: string | null; title: string; instructions: string; fromSessionId: string }) => Promise<Session>;
  addItem: (input: { title: string; parentId: string; notes: string }) => Promise<{ id: string; title: string; path: string | null }>;
  /** A question an agent asked about its ticket's requirements, and the answer: posted to the ticket when its turn ends. */
  recordClarification: (session: Session, q: { question: string; answer: string }) => void;
  /** Whether the session is a chat about a project, initiative or thread, run in its folder. */
  inFolder: (session: Session) => boolean;
  /** Whether the session is a work item's agent in a worktree whose factory lands its own work. */
  canFinish?: (session: Session) => boolean;
  /** Its work is on origin: the work item done, the session closed and its worktree removed (just after this answers). */
  finishWork?: (session: Session) => Promise<string>;
  /** The project, initiative or thread a chat in its folder is about: it writes the work in it and under it. Else null. */
  workHome?: (session: Session) => { id: string; title: string; kind: string } | null;
  /** A work item on `parentId` (default: the home itself), which must be the home or a thread or initiative inside it. */
  addWorkItem?: (homeId: string, input: { parentId?: string; title: string; brief: string }) => Promise<WorkItemInfo & { on: string }>;
  updateWorkItem?: (homeId: string, id: string, patch: { title?: string; brief?: string }) => Promise<WorkItemInfo>;
  createTicket?: (homeId: string, id: string, input: { project?: string; issueType?: string; parent?: string }) => Promise<{ key: string; url: string }>;
  /** The title or description of a thread or initiative in the home's scope. */
  updateItem?: (homeId: string, id: string, patch: { title?: string; description?: string }) => Promise<{ id: string; title: string }>;
  /** Marks a work item in the home's scope ready to go. */
  markReady?: (homeId: string, id: string) => Promise<WorkItemInfo>;
}

export interface WorkItemInfo {
  id: string;
  title: string;
  /** Its Jira ticket, or null: a draft, until Create ticket (in a project whose work items are tickets). */
  ticket: string | null;
  /** Its project's work items are Jira tickets. */
  jira: boolean;
}

const INSTRUCTIONS = `Workbench is the user's local work console. These tools see their projects, initiatives, threads and tracked tasks (projects hold initiatives; initiatives hold sub-initiatives, threads and tasks; threads hold tasks).
- Before proposing tasks, call find_items to see what already exists, so new work goes under the right initiative or thread (parentId) or adds to an existing task (addToId) instead of duplicating it. In a chat about a thread, its tasks go on that thread, not the initiative above it.
- propose_tasks doesn't add anything: the user reviews the list on the Assistant tab and adds what they want. Propose in one batch, not one call per task. It's for tracked tasks (dates, Jira, links); simple to-dos for a project, initiative or thread go in the tasks.md in its folder instead, one \`- [ ] text\` line each.
- add_item makes a new thread (one line of work to explore) or sub-initiative (a bigger area holding threads) under an initiative, as a folder in the projects folder. Tell the user what you made.
- start_agent starts a Claude Code session in its own git worktree; the user confirms it first.
- add_work_item / update_work_item (a project's, initiative's or thread's chat): write the work items that carry out it or anything inside it, each a brief an agent can start from. In a Jira project each starts as a draft until it has a ticket (create_ticket, which the user confirms). update_item renames or redescribes a thread or initiative inside it. mark_ready marks a work item ready to go, which lets the work queue start its agent; the user confirms each.
- finish_work (a work item's agent whose worktree lands its own work): once the work is pushed to origin's base branch, it marks the work item done and closes the session, removing its worktree. The last call you make.
- record_clarification (agents working on a Jira ticket): after the user answers a question you asked about what the ticket wants (its requirements or acceptance criteria, not how to build it), record the question and their answer. When your turn ends they're posted to the ticket as one comment, since they show where it wasn't clear.`;

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
}

/**
 * The tools a session gets. A chat about a project, initiative or thread, run in its folder (`inFolder`),
 * gets no propose_tasks: its tasks are its tasks.md, which it edits itself, and a review queue on
 * another tab only sent its tasks astray.
 */
export function toolsFor(session: Session, repos: { name: string }[], inFolder = false, workHome = false, finish = false): Tool[] {
  const tools: Tool[] = [
    {
      name: 'find_items',
      description: 'Search the user’s projects, initiatives, threads and tasks by words in the title, Jira keys, parent and notes. An empty query lists them all. Returns ids to use with propose_tasks.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'words to look for; "" for everything' },
          status: { type: 'string', enum: ['open', 'all'], description: 'open (default) or all, including done and dropped' },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'default 40' },
        },
      },
    },
    {
      name: 'propose_tasks',
      description:
        'Propose tasks for the user to review on the Workbench Assistant tab; nothing is added until they accept. Each task is either new (optionally under an initiative or thread, parentId) or adds a note and links to an existing item (addToId). Get ids from find_items.',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'one line: what this batch is, e.g. "Follow-ups from today’s Slack"' },
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'short, starts with a verb' },
                notes: { type: 'string', description: 'context the user will want later' },
                due: { type: 'string', description: 'YYYY-MM-DD, only if there is a real date' },
                parentId: { type: 'string', description: 'id of the initiative or thread a new task goes under' },
                addToId: { type: 'string', description: 'id of an existing task or initiative to add this to, instead of a new task' },
                jira: { type: 'array', items: { type: 'string' }, description: 'Jira keys to link, e.g. SNAP-123' },
                urls: { type: 'array', items: { type: 'string' }, description: 'links to attach (Slack, PRs, docs)' },
                reason: { type: 'string', description: 'one line on where this came from or why it goes there' },
              },
              required: ['title'],
            },
          },
        },
        required: ['summary', 'tasks'],
      },
    },
    {
      name: 'add_item',
      description:
        'Make a new item inside a project, initiative or thread. It becomes a folder in the user’s projects folder, with its description in its about.md. It starts as a thread (one line of work); whatever it goes inside holds something now, so a thread given one becomes an initiative. Get parent ids from find_items or your first message.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'short and plain; it names the folder' },
          parentId: { type: 'string', description: 'the project, initiative or thread it goes inside' },
          description: { type: 'string', description: 'a few lines on what it is and why' },
        },
        required: ['title', 'parentId'],
      },
    },
  ];
  if (session.kind === 'agent' && session.ticket) {
    tools.push({
      name: 'record_clarification',
      description: `Record a question you asked the user about what ${session.ticket} wants (its requirements or acceptance criteria) and their answer, once they've answered. When your turn ends, everything recorded in it is posted to ${session.ticket} in Jira as one comment, under the user's name. Not for questions about how to build it (which file, which approach), nor ones the ticket already answers.`,
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'the question, as a reader of the ticket would understand it without this conversation' },
          answer: { type: 'string', description: 'the user’s answer, in a sentence or two' },
        },
        required: ['question', 'answer'],
      },
    });
  }
  if (inFolder) tools.splice(tools.findIndex((t) => t.name === 'propose_tasks'), 1);
  if (workHome) tools.push(...WORK_TOOLS);
  if (finish) {
    tools.push({
      name: 'finish_work',
      description:
        'The last thing you do, once your work is pushed to origin’s base branch: Workbench checks nothing on your branch is missing from it and nothing is left uncommitted, marks your work item done, then closes this session and removes this worktree. If anything isn’t landed yet it says what, and nothing changes.',
      inputSchema: { type: 'object', properties: {} },
    });
  }
  if (session.kind === 'chat' && repos.length > 0) {
    tools.push({
      name: 'start_agent',
      description: 'Start a Claude Code agent session on a task, in its own git worktree of one of the user’s repos. The user confirms first. Link it to an item with itemId so it shows on that task.',
      inputSchema: {
        type: 'object',
        properties: {
          repo: { type: 'string', enum: repos.map((r) => r.name), description: 'which repo' },
          itemId: { type: 'string', description: 'the task or initiative it works on (from find_items)' },
          title: { type: 'string', description: 'short session title; defaults to the item’s' },
          instructions: { type: 'string', description: 'what the agent should do, with the context it needs' },
        },
        required: ['repo', 'instructions'],
      },
    });
  }
  return tools;
}

/** What a project's, initiative's or thread's own chat gets for writing the work in it and under it. */
const WORK_TOOLS: Tool[] = [
  {
    name: 'add_work_item',
    description:
      'Add a work item to this chat’s thread or initiative, or to a thread or initiative inside it (parentId; required in a project’s chat): one piece of the work, sized for one agent session, with a brief its agent starts from. In a project whose work items are Jira tickets it starts as a draft until its ticket is created. Runs without asking; mark_ready (which the user confirms) marks it ready to go.',
    inputSchema: {
      type: 'object',
      properties: {
        parentId: { type: 'string', description: 'the thread or initiative it carries out, inside this chat’s (from find_items or add_item); default: this chat’s own' },
        title: { type: 'string', description: 'short, starts with a verb; it becomes the ticket summary' },
        brief: {
          type: 'string',
          description: 'markdown an agent with no other context can start from: the goal, what we decided and why, the approach, which files and artifacts in this folder to read, and how to know it’s done (acceptance)',
        },
      },
      required: ['title', 'brief'],
    },
  },
  {
    name: 'update_work_item',
    description: 'Change the title or brief of a work item of this chat’s thread, initiative or project, or of anything inside it (the brief is replaced whole). Runs without asking.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'the work item’s id' },
        title: { type: 'string' },
        brief: { type: 'string', description: 'the whole new brief' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_ticket',
    description:
      'Create the Jira ticket for a draft work item in this chat’s scope (its thread, initiative or project and what’s inside it), from its title and brief, and link it. The user confirms first. Project, type and epic default to what the work item’s place suggests; give them only if the user said.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'the draft work item’s id' },
        project: { type: 'string', description: 'Jira project key, like SNAP' },
        issueType: { type: 'string', description: 'like Task, Story or Bug' },
        parent: { type: 'string', description: 'epic key, like SNAP-12' },
      },
      required: ['id'],
    },
  },
  {
    name: 'update_item',
    description: 'Rename a thread or initiative in this chat’s scope (its own, or one inside it), or replace its description (the body of its about.md, a few lines on what it is and where it stands). Runs without asking. It can’t close, move or delete anything.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'the thread’s or initiative’s id (from find_items or add_item)' },
        title: { type: 'string', description: 'short and plain' },
        description: { type: 'string', description: 'the whole new description' },
      },
      required: ['id'],
    },
  },
  {
    name: 'mark_ready',
    description:
      'Mark a work item in this chat’s scope ready to go: its brief (and in a Jira project, its ticket) is right, and the work queue may start its agent. The user confirms each, seeing this call. A draft without its Jira ticket can’t be ready.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'the work item’s id' } },
      required: ['id'],
    },
  },
];

type Rpc = { jsonrpc?: unknown; id?: string | number | null; method?: unknown; params?: unknown };
type Reply = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

/** Answers one JSON-RPC message from the session's Claude; null for a notification (no reply). */
export async function handleRpc(msg: unknown, session: Session, deps: McpDeps): Promise<Reply | null> {
  const m = (msg && typeof msg === 'object' ? msg : {}) as Rpc;
  const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null;
  if (typeof m.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid request' } };
  if (m.id === undefined) return null;
  const ok = (result: unknown): Reply => ({ jsonrpc: '2.0', id, result });
  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>;
  switch (m.method) {
    case 'initialize':
      return ok({
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: '0.1.0' },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: toolsFor(session, deps.repos(), deps.inFolder(session), !!deps.workHome?.(session), !!deps.canFinish?.(session)) });
    case 'tools/call': {
      const name = params.name;
      const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
      try {
        return ok(await callTool(String(name), args, session, deps));
      } catch (err) {
        return ok(text((err as Error).message, true));
      }
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}

async function callTool(name: string, args: Record<string, unknown>, session: Session, deps: McpDeps) {
  switch (name) {
    case 'find_items': {
      const found = findItems(deps.items(), typeof args.query === 'string' ? args.query : '', {
        status: args.status === 'all' ? 'all' : 'open',
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      });
      return text(found.length ? JSON.stringify(found, null, 1) : 'No items match. Try fewer or other words, or an empty query for everything.');
    }
    case 'propose_tasks': {
      if (deps.inFolder(session)) throw new Error('Not from this chat: its tasks are the tasks.md in its folder. Add a line there for each, `- [ ] text`.');
      const tasks = Array.isArray(args.tasks) ? args.tasks : [];
      const p = await deps.propose(session, typeof args.summary === 'string' ? args.summary : '', tasks);
      const adds = p.rows.filter((r) => r.addToId).length;
      return text(
        `Proposed ${p.rows.length - adds} new task(s)${adds ? ` and ${adds} addition(s) to existing items` : ''}. They wait on the Workbench Assistant tab until the user adds them; nothing has changed yet.`,
      );
    }
    case 'add_item': {
      if (typeof args.title !== 'string' || !args.title.trim()) throw new Error('Give it a title.');
      if (typeof args.parentId !== 'string' || !args.parentId) throw new Error('Say what it goes under with parentId (from find_items).');
      const made = await deps.addItem({ title: args.title, parentId: args.parentId, notes: typeof args.description === 'string' ? args.description.slice(0, 20_000) : '' });
      return text(`Made “${made.title}” (id ${made.id})${made.path ? ` in ${made.path}` : ''}. It shows in the Workbench explorer now.`);
    }
    case 'start_agent': {
      if (session.kind !== 'chat') throw new Error('Only a chat can start an agent session.');
      const repo = deps.repos().find((r) => r.name === args.repo || r.id === args.repo);
      if (!repo) throw new Error(`No repo called ${String(args.repo)}. Repos: ${deps.repos().map((r) => r.name).join(', ') || 'none'}.`);
      const instructions = typeof args.instructions === 'string' ? args.instructions.slice(0, 20_000) : '';
      if (!instructions.trim()) throw new Error('Say what the agent should do in instructions.');
      const s = await deps.startAgent({
        repoId: repo.id,
        itemId: typeof args.itemId === 'string' && args.itemId ? args.itemId : null,
        title: typeof args.title === 'string' ? args.title : '',
        instructions,
        fromSessionId: session.id,
      });
      return text(`Started “${s.title}” on branch ${s.branch} in ${repo.name}. It’s on the Workbench Agents tab; its worktree is being made and Claude starts on its own.`);
    }
    case 'add_work_item':
    case 'update_work_item':
    case 'create_ticket':
    case 'update_item':
    case 'mark_ready': {
      const home = deps.workHome?.(session);
      if (!home || !deps.addWorkItem || !deps.updateWorkItem || !deps.createTicket || !deps.updateItem || !deps.markReady)
        throw new Error('Only a project’s, initiative’s or thread’s own chat writes its work.');
      const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
      if (name === 'add_work_item') {
        const title = str(args.title, 200);
        const brief = str(args.brief, 20_000) ?? '';
        if (!title) throw new Error('Give it a title.');
        if (!brief) throw new Error('Give it a brief: what its agent is to do, and how you’ll both know it’s done.');
        const w = await deps.addWorkItem(home.id, { parentId: str(args.parentId, 100) || undefined, title, brief });
        return text(`Made work item “${w.title}” (id ${w.id}) on “${w.on}”${w.jira ? ': a draft until it has a Jira ticket (create_ticket, which the user confirms, or Create ticket on its card)' : ''}. Mark it ready to go with mark_ready (the user confirms) once its brief is right.`);
      }
      const id = str(args.id, 100);
      if (!id) throw new Error(name === 'update_item' ? 'Say which thread or initiative with id (from find_items).' : 'Say which work item with id (from add_work_item).');
      if (name === 'update_item') {
        const title = str(args.title, 200);
        const description = typeof args.description === 'string' ? args.description.slice(0, 20_000) : undefined;
        if (!title && description === undefined) throw new Error('Give a new title, a new description, or both.');
        const it = await deps.updateItem(home.id, id, { title, description });
        return text(`Updated “${it.title}”.`);
      }
      if (name === 'mark_ready') {
        const w = await deps.markReady(home.id, id);
        return text(`Marked “${w.title}” ready to go. If its project’s work queue is on, it starts its agent when an environment the queue may use is free.`);
      }
      if (name === 'update_work_item') {
        const w = await deps.updateWorkItem(home.id, id, { title: str(args.title, 200), brief: typeof args.brief === 'string' ? args.brief.slice(0, 20_000) : undefined });
        return text(`Updated “${w.title}”.`);
      }
      const t = await deps.createTicket(home.id, id, { project: str(args.project, 20), issueType: str(args.issueType, 60), parent: str(args.parent, 30) });
      return text(`Created ${t.key} (${t.url}) from the work item and linked it.`);
    }
    case 'finish_work': {
      if (!deps.finishWork || !deps.canFinish?.(session)) throw new Error('Only a work item’s agent, in a worktree whose work lands by itself, finishes this way.');
      return text(await deps.finishWork(session));
    }
    case 'record_clarification': {
      if (session.kind !== 'agent' || !session.ticket) throw new Error('Only an agent working on a Jira ticket records clarifications.');
      const q = cleanClarification(args);
      if (!q) throw new Error('Give both the question and the user’s answer.');
      deps.recordClarification(session, q);
      return text(`Recorded. It goes to ${session.ticket} as a comment when this turn ends.`);
    }
    default:
      throw new Error(`No tool called ${name}.`);
  }
}
