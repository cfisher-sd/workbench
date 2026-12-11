// What Workbench writes into a work item's Jira ticket on its own (the user asked for both, to save clicks):
//  - Clarifications: a question its agent had to ask about what the ticket wants, and the answer. They
//    show where the acceptance criteria weren't clear, so each turn's go to the ticket as one comment.
//  - Its pull requests, in a block at the top of the description, so they don't get lost in the comments.
//    Workbench touches only that block; the rest of the description is never changed.

export interface Clarification {
  id: string;
  sessionId: string;
  ticket: string;
  question: string;
  answer: string;
  createdAt: string;
  /** When it went to Jira; null while it waits for its agent's turn to end. */
  postedAt: string | null;
  /** Why posting it failed last time; it's tried again. */
  error: string | null;
}

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');

/** A question and answer from an agent's tool call, cleaned; null if either is missing. */
export function cleanClarification(args: { question?: unknown; answer?: unknown }): { question: string; answer: string } | null {
  const question = clean(args.question, 2000);
  const answer = clean(args.answer, 4000);
  return question && answer ? { question, answer } : null;
}

const text = (t: string, marks?: object[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const strong = [{ type: 'strong' }];

/** Text with its line breaks kept, as ADF inline nodes. */
function lines(t: string): object[] {
  return t.split('\n').flatMap((line, i) => [...(i > 0 ? [{ type: 'hardBreak' }] : []), ...(line ? [text(line)] : [])]);
}

/** One comment for a turn's clarifications: a heading line, then each as Q and A. */
export function clarificationsComment(rows: readonly Pick<Clarification, 'question' | 'answer'>[]): object {
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [text('Clarified while building', strong), text(' (questions its Claude agent asked, and the answers):')] },
      {
        type: 'bulletList',
        content: rows.map((r) => ({
          type: 'listItem',
          content: [{ type: 'paragraph', content: [text('Q: ', strong), ...lines(r.question), { type: 'hardBreak' }, text('A: ', strong), ...lines(r.answer)] }],
        })),
      },
    ],
  };
}

export const PR_BLOCK_LABEL = 'Pull requests:';

type Node = { type?: unknown; text?: unknown; content?: unknown; marks?: unknown; attrs?: unknown };

/** Every link in an ADF document: link marks' hrefs and cards' urls. */
export function adfLinks(doc: unknown): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const o = n as Node;
    for (const m of Array.isArray(o.marks) ? o.marks : []) {
      const href = (m as { type?: unknown; attrs?: { href?: unknown } }).attrs?.href;
      if ((m as { type?: unknown }).type === 'link' && typeof href === 'string') out.push(href);
    }
    const url = (o.attrs as { url?: unknown } | undefined)?.url;
    if ((o.type === 'inlineCard' || o.type === 'blockCard') && typeof url === 'string') out.push(url);
    for (const k of Array.isArray(o.content) ? o.content : []) walk(k);
  };
  walk(doc);
  return out;
}

/** Whether a paragraph is Workbench's block: it starts with the label in bold. */
function isPrBlock(n: unknown): boolean {
  const o = (n ?? {}) as Node;
  if (o.type !== 'paragraph' || !Array.isArray(o.content)) return false;
  const first = o.content[0] as Node | undefined;
  return first?.type === 'text' && typeof first.text === 'string' && first.text.trim() === PR_BLOCK_LABEL;
}

/** A PR's page, however it's linked (…/pull/7/files, with a #fragment, a trailing slash). */
const prPage = (u: string) => (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/i.exec(u.trim())?.[0] ?? u.trim().replace(/\/+$/, '')).toLowerCase();
const samePr = (a: string, b: string) => prPage(a) === prPage(b);

/**
 * The description with a pull request added to Workbench's block at its top (made if there's none);
 * null when the description already links it anywhere. Nothing else in it changes.
 */
export function withPr(description: unknown, pr: { number: number; title: string; url: string }): object | null {
  const doc = description && typeof description === 'object' && (description as Node).type === 'doc' ? (description as Node & { version?: unknown }) : null;
  if (doc && adfLinks(doc).some((u) => samePr(u, pr.url))) return null;
  const link = text(`#${pr.number}${pr.title ? ` ${pr.title}` : ''}`, [{ type: 'link', attrs: { href: pr.url } }]);
  const content = doc && Array.isArray(doc.content) ? [...(doc.content as unknown[])] : [];
  const at = content.findIndex(isPrBlock);
  if (at >= 0) {
    const block = content[at] as Node;
    content[at] = { ...block, content: [...(block.content as unknown[]), text(', '), link] };
  } else {
    content.unshift({ type: 'paragraph', content: [text(PR_BLOCK_LABEL, strong), text(' '), link] });
  }
  return { ...(doc ?? {}), type: 'doc', version: typeof doc?.version === 'number' ? doc.version : 1, content };
}
