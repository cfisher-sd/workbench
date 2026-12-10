// The Workbench connector: an MCP server each Claude session Workbench starts gets, so it can look through
// your tasks and initiatives, propose tasks (which wait for you on the Assistant tab) and, from a chat,
// start an agent session. Claude runs `mcpShim.ts`, which passes every JSON-RPC message to
// POST /api/mcp/:sessionId with the session's token; this file answers them.
//
// What it can't do: change or delete an item, or add one without you. Starting an agent asks you in the
// chat first (the session's settings list start_agent under "ask").

import type { Session } from '../../shared/agents.ts';
import { findItems, type Proposal } from '../../shared/proposals.ts';

export const SERVER_NAME = 'workbench';
export const READ_TOOLS = ['find_items', 'propose_tasks'] as const;
export const ASK_TOOLS = ['start_agent'] as const;
export const toolId = (name: string) => `mcp__${SERVER_NAME}__${name}`;

export interface McpDeps {
  items: () => Parameters<typeof findItems>[0];
  propose: (session: Session, summary: string, tasks: unknown[]) => Promise<Proposal>;
  repos: () => { id: string; name: string }[];
  startAgent: (input: { repoId: string; itemId: string | null; title: string; instructions: string; fromSessionId: string }) => Promise<Session>;
}

const INSTRUCTIONS = `Workbench is the user's local work console. These tools see their tasks and initiatives (initiatives are long-term and hold tasks; tasks are short-term).
- Before proposing tasks, call find_items to see what already exists, so new work goes under the right initiative (parentId) or adds to an existing task (addToId) instead of duplicating it.
- propose_tasks doesn't add anything: the user reviews the list on the Assistant tab and adds what they want. Propose in one batch, not one call per task.
- start_agent starts a Claude Code session in its own git worktree; the user confirms it first.`;

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
}

export function toolsFor(session: Session, repos: { name: string }[]): Tool[] {
  const tools: Tool[] = [
    {
      name: 'find_items',
      description: 'Search the user’s tasks and initiatives by words in the title, Jira keys, parent initiative and notes. An empty query lists them all. Returns ids to use with propose_tasks.',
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
        'Propose tasks for the user to review on the Workbench Assistant tab; nothing is added until they accept. Each task is either new (optionally under an initiative, parentId) or adds a note and links to an existing item (addToId). Get ids from find_items.',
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
                parentId: { type: 'string', description: 'id of the initiative a new task goes under' },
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
  ];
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
      return ok({ tools: toolsFor(session, deps.repos()) });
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
      const tasks = Array.isArray(args.tasks) ? args.tasks : [];
      const p = await deps.propose(session, typeof args.summary === 'string' ? args.summary : '', tasks);
      const adds = p.rows.filter((r) => r.addToId).length;
      return text(
        `Proposed ${p.rows.length - adds} new task(s)${adds ? ` and ${adds} addition(s) to existing items` : ''}. They wait on the Workbench Assistant tab until the user adds them; nothing has changed yet.`,
      );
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
    default:
      throw new Error(`No tool called ${name}.`);
  }
}
