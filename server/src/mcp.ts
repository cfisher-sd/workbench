// The Workbench connector: an MCP server each Claude session Workbench starts gets, so it can look through
// your tasks and initiatives, propose tasks (which wait for you on the Assistant tab) and, from a chat,
// start an agent session. Claude runs `mcpShim.ts`, which passes every JSON-RPC message to
// POST /api/mcp/:sessionId with the session's token; this file answers them.
//
// What it can't do: change or delete an item. Adding a thread or initiative (add_item) runs without
// asking: it only makes a folder, which Delete takes away again. Starting an agent asks you in the chat
// first (the session's settings list it under "ask", which outranks any "don't ask again" you give).

import type { Session } from '../../shared/agents.ts';
import { findItems, type Proposal } from '../../shared/proposals.ts';
import { cleanClarification } from '../../shared/ticketNotes.ts';

export const SERVER_NAME = 'workbench';
/** Run without asking. */
export const READ_TOOLS = ['find_items', 'propose_tasks', 'add_item', 'record_clarification'] as const;
/** Always asked about, every time. */
export const ASK_TOOLS = ['start_agent'] as const;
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
}

const INSTRUCTIONS = `Workbench is the user's local work console. These tools see their projects, initiatives, threads and tracked tasks (projects hold initiatives; initiatives hold sub-initiatives, threads and tasks; threads hold tasks).
- Before proposing tasks, call find_items to see what already exists, so new work goes under the right initiative or thread (parentId) or adds to an existing task (addToId) instead of duplicating it. In a chat about a thread, its tasks go on that thread, not the initiative above it.
- propose_tasks doesn't add anything: the user reviews the list on the Assistant tab and adds what they want. Propose in one batch, not one call per task. It's for tracked tasks (dates, Jira, links); simple to-dos for a project, initiative or thread go in the tasks.md in its folder instead, one \`- [ ] text\` line each.
- add_item makes a new thread (one line of work to explore) or sub-initiative (a bigger area holding threads) under an initiative, as a folder in the projects folder. Tell the user what you made.
- start_agent starts a Claude Code session in its own git worktree; the user confirms it first.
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
export function toolsFor(session: Session, repos: { name: string }[], inFolder = false): Tool[] {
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
      return ok({ tools: toolsFor(session, deps.repos(), deps.inFolder(session)) });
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
