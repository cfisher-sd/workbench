// A description in sections: the text before its first `## ` heading is the first section, which has no
// name; each `## Name` starts another. So a description stays plain markdown in about.md, readable and
// writable by hand or by a chat, and a heading a chat writes becomes a section. A `## ` inside a fenced
// code block isn't a heading.

export interface Section {
  /** null for the first section, which has no name. */
  title: string | null;
  body: string;
}

const HEADING = /^## +(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** A description split into its sections. Always at least one: the first, unnamed. */
export function splitSections(notes: string): Section[] {
  const out: Section[] = [{ title: null, body: '' }];
  const lines: string[][] = [[]];
  let fenced = false;
  for (const line of notes.split('\n')) {
    if (FENCE.test(line)) fenced = !fenced;
    const m = fenced ? null : HEADING.exec(line);
    if (m) {
      out.push({ title: cleanSectionTitle(m[1]!) || 'Untitled', body: '' });
      lines.push([]);
    } else lines[lines.length - 1]!.push(line);
  }
  return out.map((s, i) => ({ ...s, body: lines[i]!.join('\n').replace(/^\n+|\s+$/g, '') }));
}

/** Sections back into a description: the first one's text, then each `## Name` and its text. */
export function joinSections(sections: readonly Section[]): string {
  const parts: string[] = [];
  sections.forEach((s, i) => {
    const body = s.body.replace(/^\n+|\s+$/g, '');
    if (i === 0 || s.title === null) {
      if (body) parts.push(body);
    } else parts.push(body ? `## ${cleanSectionTitle(s.title) || 'Untitled'}\n\n${body}` : `## ${cleanSectionTitle(s.title) || 'Untitled'}`);
  });
  return parts.join('\n\n');
}

/** A section's name: one line, without the heading's own #s. */
export function cleanSectionTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '').trim().slice(0, 200);
}
