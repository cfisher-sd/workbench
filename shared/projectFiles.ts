// The projects folder: projects, initiatives and threads as folders, each with one markdown file named for
// its kind (project.md, initiative.md, thread.md) holding its fields as YAML frontmatter and its notes as
// the body. Ids live inside the files, so folders can be renamed and moved freely.
//
//   ---
//   id: 1b4e…
//   title: Checkout revamp
//   status: open
//   links:
//     - jira: SNAP-123
//     - session: 7f0c…
//     - url: https://example.com/doc
//       label: The design doc
//   ---
//
//   Notes, in markdown.

import { parse, stringify } from 'yaml';
import { cleanImportance, cleanReached, cleanNotes, cleanTitle, makeLink, sameTarget, type Item, type ItemKind, type ItemLink, cleanSetup } from './items.ts';
import { hashOf } from './hash.ts';

export type FileKind = Exclude<ItemKind, 'task'>;

/** Every folder item's own file, whatever it is: a folder is an item only if it has one. */
export const ITEM_FILE = 'about.md';
/** The files folder items had before (one per kind, and threads' older name): each becomes about.md. */
export const OLD_ITEM_FILES = ['project.md', 'initiative.md', 'thread.md', 'entry.md'] as const;

/** Whether a file at the top of a folder is its item file (or an old one). */
export function isItemFile(name: string): boolean {
  return name === ITEM_FILE || (OLD_ITEM_FILES as readonly string[]).includes(name);
}

/** A title as a folder name: no slashes, colons or leading dots, at most 80 characters. */
export function folderName(title: string): string {
  const name = title
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return name || 'Untitled';
}

/** `name`, or "name-2", "name-3"… whichever isn't taken. Case-insensitive, as macOS folders are. */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  if (!lower.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!lower.has(`${name}-${n}`.toLowerCase())) return `${name}-${n}`;
}

/** Whether a folder's name still fits its title, so no rename is needed: "Title" or "Title-2". */
export function nameFits(name: string, title: string): boolean {
  const base = folderName(title).toLowerCase();
  const n = name.toLowerCase();
  return n === base || (n.startsWith(`${base}-`) && /^\d+$/.test(n.slice(base.length + 1)));
}

/** The fields a folder's file keeps. History and flags stay in the database. */
export type FileFields = Pick<
  Item,
  'id' | 'title' | 'notes' | 'status' | 'links' | 'closedBy' | 'importance' | 'pinnedFirst' | 'reached' | 'createdAt' | 'updatedAt' | 'doneAt' | 'titleSource' | 'setup'
> & { order: number };

/** A link as it's written: { jira: KEY, url? }, { session: id } or { url, label }. */
function linkEntry(l: ItemLink): Record<string, string> {
  if (l.type === 'jira') return l.url ? { jira: l.key, url: l.url } : { jira: l.key };
  if (l.type === 'session') return { session: l.sessionId };
  return { url: l.url, label: l.label };
}

/** The file for an item. Unset fields are left out. */
export function writeFile(f: FileFields): string {
  const front: Record<string, unknown> = { id: f.id, title: f.title, status: f.status };
  if (f.importance !== null) front.importance = f.importance;
  if (f.pinnedFirst) front.pin = true;
  if (f.reached) front.stage = f.reached;
  if (f.titleSource) front['title-from'] = f.titleSource;
  // A project's setup, where it isn't the default.
  if (f.setup?.tickets === 'none') front.tickets = 'none';
  if (f.setup && f.setup.environments.length > 0) front.environments = f.setup.environments;
  if (f.setup?.inbox) front.inbox = true;
  front.order = f.order;
  front.created = f.createdAt;
  front.updated = f.updatedAt;
  if (f.doneAt) front.done = f.doneAt;
  if (f.closedBy && f.status !== 'open') front['closed-by'] = f.closedBy;
  if (f.links.length > 0) front.links = f.links.map(linkEntry);
  return `---\n${stringify(front, { lineWidth: 0 })}---\n` + (f.notes ? `\n${f.notes}\n` : '');
}

/** A folder item's link id: a hash of what it points at, so it's the same every time the file is read. */
export function linkIdFor(l: ItemLink): string {
  return `l${hashOf(JSON.stringify(linkEntry(l))).toString(36)}`;
}

/** A link with its id made the stable one. */
export function withStableId(l: ItemLink): ItemLink {
  const id = linkIdFor(l);
  return l.id === id ? l : { ...l, id };
}

/** A written link back into a link. Also takes a bare "SNAP-1" or URL. */
export function parseLink(raw: unknown): ItemLink | null {
  const link = readLink(raw, 'x');
  return link && withStableId(link);
}

function readLink(raw: unknown, id: string): ItemLink | null {
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (/^https?:\/\//i.test(t) && !/\/browse\/[A-Z]/i.test(t)) return makeLink({ type: 'url', url: t }, id);
    return makeLink({ type: 'jira', key: t, url: /^https?:/i.test(t) ? t : null }, id);
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.jira === 'string') return makeLink({ type: 'jira', key: r.jira, url: r.url ?? null }, id);
  if (typeof r.session === 'string') return makeLink({ type: 'session', sessionId: r.session }, id);
  if (typeof r.url === 'string') return makeLink({ type: 'url', url: r.url, label: r.label }, id);
  return null;
}

export interface ParsedFile {
  /** What the file says; a missing id, title, date or order is null for the caller to fill. */
  id: string | null;
  title: string | null;
  fields: Omit<FileFields, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'order'> & { createdAt: string | null; updatedAt: string | null; order: number | null };
}

/** Reads a folder's file: frontmatter if it has any (broken frontmatter counts as none), and the rest as notes. */
export function parseFile(text: string): ParsedFile {
  const src = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = src.match(/^---\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/);
  let front: Record<string, unknown> = {};
  if (m) {
    try {
      const parsed: unknown = parse(m[1]!);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) front = parsed as Record<string, unknown>;
    } catch {
      front = {};
    }
  }
  const body = m ? src.slice(m[0].length) : src;
  const str = (k: string): string | null => {
    const v = front[k];
    return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : v instanceof Date ? v.toISOString() : null;
  };
  const links: ItemLink[] = [];
  for (const raw of Array.isArray(front.links) ? front.links : []) {
    const link = parseLink(raw);
    if (link && !links.some((l) => sameTarget(l, link))) links.push(link);
  }
  const status = str('status');
  const closed = status === 'done' || status === 'dropped';
  const iso = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? v : null);
  const id = str('id');
  return {
    id: id && /^[\w-]{1,100}$/.test(id) ? id : null,
    title: cleanTitle(str('title')) || null,
    fields: {
      notes: cleanNotes(body.replace(/^\n+/, '')),
      status: closed ? (status as 'done' | 'dropped') : 'open',
      links,
      closedBy: closed ? (front['closed-by'] === 'jira' ? 'jira' : 'you') : null,
      importance: cleanImportance(front.importance),
      pinnedFirst: front.pin === true,
      reached: cleanReached(front.stage),
      titleSource: str('title-from'),
      setup: cleanSetup({ tickets: front.tickets, environments: front.environments, inbox: front.inbox }),
      createdAt: iso(str('created')),
      updatedAt: iso(str('updated')),
      doneAt: closed ? iso(str('done')) : null,
      order: typeof front.order === 'number' && Number.isFinite(front.order) ? front.order : null,
    },
  };
}
