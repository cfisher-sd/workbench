import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../shared/agents.ts';
import { adfToText } from '../../shared/jira.ts';
import { Db } from '../src/db.ts';
import { handleRpc, toolsFor, type McpDeps } from '../src/mcp.ts';
import { TicketNotes, type TicketJira } from '../src/ticketNotes.ts';

let dir: string;
let db: Db;
let comments: { key: string; text: string }[];
let descriptions: Map<string, unknown>;
let edits: number;
let failing: boolean;
const jira: TicketJira = {
  configured: async () => true,
  commentDoc: async (key, body) => {
    if (failing) throw new Error('Jira returned 503');
    comments.push({ key, text: adfToText(body) });
  },
  description: async (key) => descriptions.get(key) ?? null,
  setDescription: async (key, doc) => {
    if (failing) throw new Error('Jira returned 403');
    edits++;
    descriptions.set(key, doc);
  },
};
const notes = () => new TicketNotes({ db, jira });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-notes-'));
  db = Db.open(dir);
  comments = [];
  descriptions = new Map();
  edits = 0;
  failing = false;
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe('clarifications to the ticket', () => {
  it('posts a turn’s as one comment, once, and keeps a failure to try again', async () => {
    const n = notes();
    n.record('s1', 'SNAP-1', { question: 'Show the count at 1?', answer: 'No, only 2+.' });
    n.record('s1', 'SNAP-1', { question: 'Which bar?', answer: 'Daily wins.' });
    n.record('s2', 'SNAP-2', { question: 'Other session?', answer: 'Yes.' });
    failing = true;
    await n.post('s1');
    expect(n.list('SNAP-1').map((c) => c.error)).toEqual(['Jira returned 503', 'Jira returned 503']);
    failing = false;
    await Promise.all([n.post('s1'), n.post('s1')]);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.key).toBe('SNAP-1');
    expect(comments[0]!.text).toContain('Q: Show the count at 1?\n  A: No, only 2+.');
    expect(comments[0]!.text).toContain('Q: Which bar?');
    expect(n.list('SNAP-1').every((c) => c.postedAt && !c.error)).toBe(true);
    // Another session's wait for their own turn; a post with no session takes everything left.
    expect(n.list('SNAP-2')[0]!.postedAt).toBeNull();
    await n.post();
    expect(comments.map((c) => c.key)).toEqual(['SNAP-1', 'SNAP-2']);
  });
});

describe('pull requests into the description', () => {
  const pr = { number: 7, title: 'Fix', url: 'https://github.com/o/r/pull/7' };

  it('adds it once, and never again after it’s taken out by hand, even after a restart', async () => {
    descriptions.set('SNAP-1', { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'AC' }] }] });
    const n = notes();
    await Promise.all([n.addPr('SNAP-1', pr), n.addPr('SNAP-1', pr)]);
    expect(edits).toBe(1);
    expect(adfToText(descriptions.get('SNAP-1'))).toBe('Pull requests: #7 Fix\nAC');
    descriptions.set('SNAP-1', { type: 'doc', version: 1, content: [] });
    await n.addPr('SNAP-1', pr);
    await notes().addPr('SNAP-1', pr);
    expect(edits).toBe(1);
  });

  it('doesn’t edit a description that already links it, and waits a while after a failure', async () => {
    descriptions.set('SNAP-2', { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see PR', marks: [{ type: 'link', attrs: { href: pr.url } }] }] }] });
    await notes().addPr('SNAP-2', pr);
    expect(edits).toBe(0);
    failing = true;
    const n = notes();
    await n.addPr('SNAP-3', pr);
    failing = false;
    await n.addPr('SNAP-3', pr);
    expect(edits).toBe(0);
  });
});

describe('the record_clarification tool', () => {
  const session = (o: Partial<Session>) => ({ id: 's1', kind: 'agent', ticket: 'SNAP-1', ...o }) as Session;
  const recorded: unknown[] = [];
  const deps = { recordClarification: (s: Session, q: unknown) => recorded.push([s.id, q]), repos: () => [], inFolder: () => false } as unknown as McpDeps;
  const call = async (s: Session, args: object) => {
    const r = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'record_clarification', arguments: args } }, s, deps))!.result as { content: { text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, isError: r.isError === true };
  };

  it('is offered only to an agent with a ticket', () => {
    expect(toolsFor(session({}), []).some((t) => t.name === 'record_clarification')).toBe(true);
    expect(toolsFor(session({ ticket: null }), []).some((t) => t.name === 'record_clarification')).toBe(false);
    expect(toolsFor(session({ kind: 'chat' }), []).some((t) => t.name === 'record_clarification')).toBe(false);
  });

  it('records a question and answer for its ticket', async () => {
    expect(await call(session({}), { question: 'At 1?', answer: 'No.' })).toEqual({ text: 'Recorded. It goes to SNAP-1 as a comment when this turn ends.', isError: false });
    expect(recorded).toEqual([['s1', { question: 'At 1?', answer: 'No.' }]]);
    expect((await call(session({}), { question: 'At 1?' })).isError).toBe(true);
    expect((await call(session({ ticket: null }), { question: 'a', answer: 'b' })).isError).toBe(true);
  });
});
