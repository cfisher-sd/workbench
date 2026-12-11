import { describe, expect, it } from 'vitest';
import { adfToText } from '../jira.ts';
import { adfLinks, cleanClarification, clarificationsComment, PR_BLOCK_LABEL, withPr } from '../ticketNotes.ts';

const pr = { number: 7, title: 'SNAP-1: Fix it', url: 'https://github.com/o/r/pull/7' };
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

describe('clarifications', () => {
  it('needs both a question and an answer', () => {
    expect(cleanClarification({ question: ' Show at 1? ', answer: 'No, only 2+.' })).toEqual({ question: 'Show at 1?', answer: 'No, only 2+.' });
    expect(cleanClarification({ question: 'Q?', answer: '  ' })).toBeNull();
    expect(cleanClarification({ question: 3, answer: 'a' })).toBeNull();
  });

  it('makes one comment, each as Q and A, line breaks kept', () => {
    const doc = clarificationsComment([
      { question: 'Show the count at 1?', answer: 'No, only 2+.' },
      { question: 'Which bar?', answer: 'The daily wins bar.\nNot the season pass.' },
    ]);
    expect(adfToText(doc)).toBe(
      'Clarified while building (questions its Claude agent asked, and the answers):\n- Q: Show the count at 1?\n  A: No, only 2+.\n- Q: Which bar?\n  A: The daily wins bar.\n  Not the season pass.',
    );
  });
});

describe('the pull request block in a description', () => {
  it('starts one at the top, leaving the rest as it was', () => {
    const before = { type: 'doc', version: 1, content: [para('As a player I want…'), para('AC: …')] };
    const after = withPr(before, pr) as { content: unknown[] };
    expect(adfToText(after)).toBe(`${PR_BLOCK_LABEL} #7 SNAP-1: Fix it\nAs a player I want…\nAC: …`);
    expect(after.content.slice(1)).toEqual(before.content);
    expect(adfLinks(after)).toEqual([pr.url]);
    // The original isn't changed.
    expect(before.content).toHaveLength(2);
  });

  it('adds a second to the same block', () => {
    const once = withPr({ type: 'doc', version: 1, content: [para('Body')] }, pr);
    const twice = withPr(once, { number: 9, title: 'Follow-up', url: 'https://github.com/o/r/pull/9' });
    expect(adfToText(twice)).toBe(`${PR_BLOCK_LABEL} #7 SNAP-1: Fix it, #9 Follow-up\nBody`);
  });

  it('leaves it alone when the description already links it anywhere, however', () => {
    const linked = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://github.com/o/r/pull/7/files' } }] }] };
    expect(withPr(linked, pr)).toBeNull();
    expect(withPr(withPr(null, pr), pr)).toBeNull();
  });

  it('makes a description for a ticket without one', () => {
    expect(adfToText(withPr(null, pr))).toBe(`${PR_BLOCK_LABEL} #7 SNAP-1: Fix it`);
  });
});
