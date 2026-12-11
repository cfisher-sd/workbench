// A folder's artifacts/: one small markdown file per thing made elsewhere (a published claude.ai
// artifact, a doc), recording where it lives. Workbench lists them as a thread's (or initiative's)
// artifacts, not as files.
//
//   ---
//   title: Short vegetable list
//   url: https://claude.ai/artifact/…
//   ---
//   Six vegetables with a cooking tip each.

import { parse } from 'yaml';

export const ARTIFACTS_DIR = 'artifacts';

export interface Artifact {
  /** Its record, relative to the item's folder: artifacts/<name>.md. */
  file: string;
  title: string;
  /** Where it lives; null if the record has no web link. */
  url: string | null;
  /** The record's body: a line or two on what it is. */
  about: string;
}

/** Reads one record. Its title falls back to the file's name; a url that isn't http(s) is dropped. */
export function parseArtifact(file: string, text: string): Artifact {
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
  return {
    file,
    title: (str('title') || name).slice(0, 300),
    url: /^https?:\/\/\S+$/i.test(url) ? url : null,
    about: body.length > 400 ? `${body.slice(0, 400)}…` : body,
  };
}
