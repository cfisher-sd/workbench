// A folder's artifacts/: one small markdown file per thing made elsewhere (a published claude.ai
// artifact, a doc), recording where it lives. Workbench lists them as a thread's (or initiative's)
// artifacts, not as files. When a chat publishes a claude.ai artifact, Workbench writes its record
// itself, from the publish tool's answer (see publishedArtifact).
//
//   ---
//   title: Short vegetable list
//   url: https://claude.ai/artifact/…
//   ---
//   Six vegetables with a cooking tip each.

import { parse, stringify } from 'yaml';
import { folderName, uniqueName } from './projectFiles.ts';

export const ARTIFACTS_DIR = 'artifacts';

export interface Artifact {
  /** Its record, relative to the item's folder: artifacts/<name>.md. */
  file: string;
  title: string;
  /** Where it lives; null if the record has no web link. */
  url: string | null;
  /** The record's body: a line or two on what it is. */
  about: string;
  /** When the record was last written (its file's time); null if unknown. */
  at: string | null;
}

/**
 * Reads one record. Its title falls back to the file's name; a title that's only its link's site (what an
 * unnamed link was given) reads as the name in its address instead. A url that isn't http(s) is dropped.
 */
export function parseArtifact(file: string, text: string, at: string | null = null): Artifact {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  let front: Record<string, unknown> = {};
  if (m) {
    try {
      const v = parse(m[1]!);
      if (v && typeof v === 'object' && !Array.isArray(v)) front = v as Record<string, unknown>;
    } catch {
      // Broken frontmatter: read it as body only.
    }
  }
  const body = (m ? m[2]! : text).trim();
  const str = (k: string) => (typeof front[k] === 'string' ? (front[k] as string).trim() : '');
  const url = str('url');
  const name = file.slice(file.lastIndexOf('/') + 1).replace(/\.md$/i, '').replace(/[-_]+/g, ' ');
  const link = /^https?:\/\/\S+$/i.test(url) ? url : null;
  const stored = str('title');
  // Named only after its site (or, for a Jira ticket, the word in its path): named from its link instead.
  const generic = !stored || stored === siteOf(link ?? '') || stored === hostOf(link ?? '') || (link !== null && jiraKeyOf(link) !== null && ['jira', 'browse'].includes(stored.toLowerCase()));
  const title = link && generic ? titleFromUrl(link) : stored || name;
  return {
    file,
    title: title.slice(0, 300),
    url: link,
    about: body.length > 400 ? `${body.slice(0, 400)}…` : body,
    at,
  };
}

/** The artifacts connector's tools that publish a page, whose answers carry its link. */
const PUBLISH_TOOLS = /(^|__)(publish_files|publish_version|edit_version)$/;

/**
 * The artifact a tool call published, from a PostToolUse hook's tool_name and tool_response: its
 * title and claude.ai link, or null if the call wasn't a publish (or failed).
 */
export function publishedArtifact(toolName: unknown, response: unknown): { title: string; url: string } | null {
  if (typeof toolName !== 'string' || !/claude[-_]artifacts/.test(toolName) || !PUBLISH_TOOLS.test(toolName)) return null;
  const texts: string[] = [];
  const collect = (v: unknown) => {
    if (typeof v === 'string') texts.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.url === 'string') texts.push(JSON.stringify(o));
      else if (typeof o.text === 'string') texts.push(o.text);
      else if ('content' in o) collect(o.content);
    }
  };
  collect(response);
  for (const t of texts) {
    let o: unknown;
    try {
      o = JSON.parse(t);
    } catch {
      continue;
    }
    if (!o || typeof o !== 'object') continue;
    const { url, title } = o as { url?: unknown; title?: unknown };
    if (typeof url === 'string' && /^https:\/\/claude\.ai\/\S+$/.test(url)) return { url, title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 300) : 'Untitled artifact' };
  }
  return null;
}

/**
 * What to write so `found` has a record among `records` (each an artifacts/ file and its text): a new
 * artifacts/<title>.md, or the one with its link retitled (its body kept); null when it's already there.
 */
export function artifactRecord(records: readonly { file: string; text: string }[], found: { title: string; url: string }): { file: string; text: string } | null {
  const front = (title: string) => `---\n${stringify({ title, url: found.url }, { lineWidth: 0 })}---\n`;
  for (const r of records) {
    const a = parseArtifact(r.file, r.text);
    if (a.url !== found.url) continue;
    if (a.title === found.title) return null;
    const body = /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/.exec(r.text)?.[1] ?? r.text;
    return { file: r.file, text: front(found.title) + body };
  }
  const taken = new Set(records.map((r) => r.file.slice(r.file.lastIndexOf('/') + 1).replace(/\.md$/i, '')));
  const name = uniqueName(folderName(found.title) || 'artifact', taken);
  return { file: `${ARTIFACTS_DIR}/${name}.md`, text: front(found.title) };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** A link's site, for a record with no line on what it is: "claude.ai", "docs.google.com". */
export function siteOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The title of a markdown file: its first heading, if it has one near the top; else null. */
export function markdownTitle(text: string): string | null {
  const lines = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split(/\r?\n/, 40);
  for (const l of lines) {
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) return m[1]!.slice(0, 200);
  }
  return null;
}

/**
 * A name for a link nobody named, from its address: the last part of its path that reads as words
 * (a Confluence page's "The+Facade+Initiative", a post's "my-great-post"), else its site.
 */
/** The Jira ticket a link opens (…/browse/SNAP-12, or a board's ?selectedIssue=SNAP-12), or null. */
export function jiraKeyOf(url: string): string | null {
  const m = /\/browse\/([A-Z][A-Z0-9]{1,9}-\d{1,7})(?:[/?#]|$)/.exec(url) ?? /[?&]selectedIssue=([A-Z][A-Z0-9]{1,9}-\d{1,7})(?:&|#|$)/.exec(url);
  return m ? m[1]! : null;
}

export function titleFromUrl(url: string): string {
  const key = jiraKeyOf(url);
  if (key) return key;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.slice(0, 120);
  }
  const parts = u.pathname.split('/').filter(Boolean).reverse();
  for (const raw of parts) {
    let p: string;
    try {
      p = decodeURIComponent(raw.replace(/\+/g, ' '));
    } catch {
      continue;
    }
    p = p.replace(/\.(html?|php|aspx?)$/i, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    // Words, not an id or a key: two or more words of letters, or one plain word ("budget", "Roadmap").
    const words = p.split(' ').filter((w) => /^\p{L}{2,}/u.test(w));
    if (words.length >= 2 || /^\p{Lu}?\p{Ll}{2,29}$/u.test(p)) {
      if (['edit', 'view', 'wiki', 'pages', 'spaces', 'browse', 'artifact', 'artifacts', 'd', 'doc', 'document'].includes(p.toLowerCase())) continue;
      return p.slice(0, 200);
    }
  }
  return siteOf(url) || url.slice(0, 120);
}
