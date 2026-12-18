// The projects folder on disk (see shared/projectFiles.ts). Reads it into items, writes items back as
// folders and files, and watches it so edits made outside Workbench (an editor, an agent, Finder) show up.
// Writes are synchronous, so a batch of item changes lands together.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { cleanIcon, ICON_MAX, ICON_TYPES, isFileKind, type FileInfo, type Item, type ItemKind } from '../../shared/items.ts';
import { parseTaskList, TASKS_FILE, type TaskLine } from '../../shared/taskList.ts';
import { ARTIFACTS_DIR, markdownTitle, parseArtifact, type Artifact } from '../../shared/artifacts.ts';
import { folderName, isItemFile, ITEM_FILE, nameFits, OLD_ITEM_FILES, parseFile, uniqueName, writeFile } from '../../shared/projectFiles.ts';

/** A thread lists at most this many of its files. */
const MAX_FILES = 200;
/** The biggest file shown in Workbench. */
const MAX_READ = 512 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git']);
export const TRASH = '.trash';

type Loaded = Omit<Item, 'history' | 'flag'>;

export class ProjectTree {
  readonly root: string;
  /** Each item's folder, relative to the root, as it is on disk now. */
  private dirs = new Map<string, string>();
  /** Each item's file as last read or written, so unchanged ones aren't rewritten. */
  private texts = new Map<string, string>();
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(root: string) {
    this.root = root;
  }

  abs(rel: string): string {
    return path.join(this.root, rel);
  }

  /**
   * Every project, initiative and thread under the root, parents before children, siblings in their
   * order. A folder is an item only if it has an about.md (an older project.md, initiative.md, thread.md
   * or entry.md is renamed to it); files without an id, or with a repeated one, get a new id written
   * back. Kinds here are provisional (a project at the top, else a thread): deriveKinds settles them.
   */
  load(): Loaded[] {
    mkdirSync(this.root, { recursive: true });
    this.dirs.clear();
    this.texts.clear();
    const out: Loaded[] = [];
    const walk = (rel: string, parent: { id: string; kind: ItemKind } | null) => {
      const found: { item: Loaded; order: number | null }[] = [];
      for (const name of this.subdirs(rel)) {
        const dirRel = rel ? path.join(rel, name) : name;
        if (!this.isItem(dirRel)) continue;
        const item = this.read(dirRel, parent ? 'thread' : 'project', parent?.id ?? null, name, out);
        if (item) found.push(item);
      }
      found.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.item.createdAt.localeCompare(b.item.createdAt) || a.item.title.localeCompare(b.item.title));
      for (const { item } of found) {
        out.push(item);
        walk(item.path!, { id: item.id, kind: item.kind });
      }
    };
    walk('', null);
    return out;
  }

  private subdirs(rel: string): string[] {
    try {
      return readdirSync(this.abs(rel), { withFileTypes: true })
        // A folder item's artifacts/ holds its artifact records, not an item.
        .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name) && !(rel && d.name === ARTIFACTS_DIR))
        .map((d) => d.name)
        .sort();
    } catch {
      return [];
    }
  }

  /** Whether a folder is an item: it has an about.md, made from an older item file if that's what it has. */
  private isItem(rel: string): boolean {
    const file = path.join(this.abs(rel), ITEM_FILE);
    if (existsSync(file)) return true;
    for (const old of OLD_ITEM_FILES) {
      if (!existsSync(path.join(this.abs(rel), old))) continue;
      try {
        renameSync(path.join(this.abs(rel), old), file);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /** Whether a folder inside an item is another item (so not part of the first one's files). */
  private holdsItem(rel: string): boolean {
    return [ITEM_FILE, ...OLD_ITEM_FILES].some((f) => existsSync(path.join(this.abs(rel), f)));
  }

  private read(rel: string, kind: 'project' | 'thread', parentId: string | null, name: string, seen: readonly Loaded[]): { item: Loaded; order: number | null } | null {
    const file = path.join(this.abs(rel), ITEM_FILE);
    let text = '';
    let stat;
    try {
      text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      stat = statSync(existsSync(file) ? file : this.abs(rel));
    } catch {
      return null;
    }
    const parsed = parseFile(text);
    let id = parsed.id;
    if (!id || seen.some((i) => i.id === id) || this.dirs.has(id)) id = randomUUID();
    // A project's folder holds only its items; anything else keeps its files and artifacts.
    const files = kind === 'project' ? { list: [], info: {}, latest: 0 } : this.filesIn(rel);
    const f = parsed.fields;
    const created = f.createdAt ?? stat.birthtime.toISOString();
    let updated = f.updatedAt ?? stat.mtime.toISOString();
    if (files.latest > Date.parse(updated)) updated = new Date(files.latest).toISOString();
    const item: Loaded = {
      id,
      kind,
      title: parsed.title ?? (name || 'Untitled'),
      notes: f.notes,
      status: f.status,
      parentId,
      due: null,
      links: f.links,
      closedBy: f.closedBy,
      importance: f.importance,
      pinnedFirst: f.pinnedFirst,
      reached: kind === 'project' ? null : f.reached,
      setup: kind === 'project' ? f.setup : null,
      stage: 'todo',
      workItem: false,
      path: rel,
      files: files.list,
      fileInfo: files.info,
      taskList: this.taskListIn(rel),
      artifacts: this.artifactsIn(rel),
      createdAt: created,
      updatedAt: updated,
      doneAt: f.status === 'open' ? null : (f.doneAt ?? updated),
      titleSource: f.titleSource,
    };
    this.dirs.set(id, rel);
    // A file that's missing, has no id, or a repeated one is written back whole.
    if (!text || id !== parsed.id) {
      const fixed = writeFile({ ...item, order: f.order ?? 0 });
      writeFileSync(file, fixed);
      text = fixed;
    }
    this.texts.set(id, text);
    return { item, order: f.order };
  }

  /** The tasks in a folder's tasks.md, if it has one. */
  private taskListIn(rel: string): TaskLine[] {
    const file = path.join(this.abs(rel), TASKS_FILE);
    try {
      return existsSync(file) ? parseTaskList(readFileSync(file, 'utf8')) : [];
    } catch {
      return [];
    }
  }

  /** The records in a folder's artifacts/, by name. */
  private artifactsIn(rel: string): Artifact[] {
    const dir = path.join(this.abs(rel), ARTIFACTS_DIR);
    try {
      if (!existsSync(dir)) return [];
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && /\.md$/i.test(d.name) && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort()
        .slice(0, MAX_FILES)
        .map((name) => {
          const file = path.join(dir, name);
          return parseArtifact(`${ARTIFACTS_DIR}/${name}`, readFileSync(file, 'utf8'), statSync(file).mtime.toISOString());
        });
    } catch {
      return [];
    }
  }

  /** A thread's other files, relative to its folder, and when the newest of them changed (not its tasks.md, which is its task list, nor its artifacts/, which are its artifacts). */
  private filesIn(rel: string): { list: string[]; info: Record<string, FileInfo>; latest: number } {
    const list: string[] = [];
    const info: Record<string, FileInfo> = {};
    let latest = 0;
    const walk = (sub: string, depth: number) => {
      if (depth > 4 || list.length >= MAX_FILES) return;
      let dirents;
      try {
        dirents = readdirSync(path.join(this.abs(rel), sub), { withFileTypes: true });
      } catch {
        return;
      }
      for (const d of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
        if (d.name.startsWith('.') || SKIP_DIRS.has(d.name) || (sub === '' && d.name === ARTIFACTS_DIR && d.isDirectory())) continue;
        const p = sub ? path.join(sub, d.name) : d.name;
        // A folder that's an item of its own (one inside this one) isn't part of this one's files.
        if (d.isDirectory()) {
          if (!this.holdsItem(path.join(rel, p))) walk(p, depth + 1);
        } else if (d.isFile() && !(sub === '' && (isItemFile(d.name) || d.name === TASKS_FILE))) {
          if (list.length >= MAX_FILES) return;
          list.push(p);
          try {
            const full = path.join(this.abs(rel), p);
            const st = statSync(full);
            latest = Math.max(latest, st.mtimeMs);
            // A markdown file is named by its first heading (read only if it's a reasonable size).
            const title = /\.(md|markdown)$/i.test(d.name) && st.size < 256_000 ? markdownTitle(readFileSync(full, 'utf8')) : null;
            info[p] = { title, at: st.mtime.toISOString() };
          } catch {
            // Gone already.
          }
        }
      }
    };
    walk('', 0);
    return { list, info, latest };
  }

  /**
   * Makes the disk match `next`: new items get folders, renamed or moved ones have theirs renamed or
   * moved (with everything inside), changed ones get their file rewritten, and removed ones go to
   * .trash. Returns `next` with each file item's `path` set to where it now lives.
   */
  write(prev: readonly Item[], next: readonly Item[]): Item[] {
    mkdirSync(this.root, { recursive: true });
    const files = next.filter((i) => isFileKind(i.kind));
    const byId = new Map(files.map((i) => [i.id, i]));
    const kept = new Set(files.map((i) => i.id));
    const wanted = new Map<string, string>();
    const order = new Map<string, number>();
    const siblings = new Map<string | null, Item[]>();
    for (const i of files) {
      const p = i.parentId && byId.has(i.parentId) ? i.parentId : null;
      siblings.set(p, [...(siblings.get(p) ?? []), i]);
    }
    for (const list of siblings.values()) list.forEach((i, n) => order.set(i.id, n));

    // Parents first, so a child's place is worked out inside its parent's new one.
    const place = (item: Item, depth = 0): string => {
      const done = wanted.get(item.id);
      if (done !== undefined) return done;
      const parent = item.parentId ? byId.get(item.parentId) : undefined;
      const parentDir = parent && depth < 100 ? place(parent, depth + 1) : '';
      const current = this.dirs.get(item.id);
      const taken = new Set([...this.namesIn(parentDir)].filter((n) => !current || path.join(parentDir, n) !== current));
      for (const [id, dir] of wanted) if (id !== item.id && path.dirname(dir) === (parentDir || '.')) taken.add(path.basename(dir));
      const currentName = current ? path.basename(current) : null;
      const name = currentName && path.dirname(current!) === (parentDir || '.') && nameFits(currentName, item.title) ? currentName : uniqueName(folderName(item.title), taken);
      const dir = parentDir ? path.join(parentDir, name) : name;
      wanted.set(item.id, dir);
      if (current !== dir) {
        if (current && existsSync(this.abs(current))) {
          mkdirSync(path.dirname(this.abs(dir)), { recursive: true });
          renameSync(this.abs(current), this.abs(dir));
          // Everything inside moved with it.
          for (const [id, d] of this.dirs) if (d.startsWith(`${current}${path.sep}`)) this.dirs.set(id, dir + d.slice(current.length));
        } else {
          mkdirSync(this.abs(dir), { recursive: true });
        }
        this.dirs.set(item.id, dir);
      }
      return dir;
    };
    for (const item of files) place(item);

    for (const item of files) {
      const dir = wanted.get(item.id)!;
      const text = writeFile({ ...item, order: order.get(item.id) ?? 0 });
      const file = path.join(this.abs(dir), ITEM_FILE);
      if (this.texts.get(item.id) !== text || !existsSync(file)) {
        writeFileSync(file, text);
        this.texts.set(item.id, text);
      }
    }

    // Gone: to the trash, after anything still wanted has moved out of it.
    for (const item of prev) {
      if (!isFileKind(item.kind) || kept.has(item.id)) continue;
      const dir = this.dirs.get(item.id);
      this.dirs.delete(item.id);
      this.texts.delete(item.id);
      if (!dir || !existsSync(this.abs(dir))) continue;
      if ([...wanted.values()].some((w) => w.startsWith(`${dir}${path.sep}`))) {
        // Its children stayed (moved up); only its own file goes.
        rmSync(path.join(this.abs(dir), ITEM_FILE), { force: true });
        continue;
      }
      const trash = path.join(this.root, TRASH);
      mkdirSync(trash, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      renameSync(this.abs(dir), path.join(trash, `${stamp}-${path.basename(dir)}`));
    }

    return next.map((i) => {
      if (!isFileKind(i.kind)) return i.path === null && i.files.length === 0 && i.taskList.length === 0 && i.artifacts.length === 0 ? i : { ...i, path: null, files: [], fileInfo: {}, taskList: [], artifacts: [] };
      const dir = wanted.get(i.id)!;
      return i.path === dir ? i : { ...i, path: dir };
    });
  }

  private namesIn(rel: string): Set<string> {
    try {
      return new Set(readdirSync(this.abs(rel), { withFileTypes: true }).map((d) => d.name));
    } catch {
      return new Set();
    }
  }

  /**
   * A file inside an item's folder, as text: null when `rel` isn't a file inside it (no climbing out
   * with .. or a link), or it's too big. Binary files come back flagged, without their bytes.
   */
  readFile(dir: string, rel: string): { path: string; size: number; binary: boolean; text: string } | null {
    if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel)) return null;
    try {
      const base = realpathSync(this.abs(dir));
      const file = realpathSync(path.join(base, rel));
      const inside = path.relative(base, file);
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > MAX_READ) return null;
      const bytes = readFileSync(file);
      const binary = bytes.includes(0);
      return { path: inside, size: stat.size, binary, text: binary ? '' : bytes.toString('utf8') };
    } catch {
      return null;
    }
  }

  /** A project's icon image, if `name` is a file at the top of its folder and no bigger than ICON_MAX. */
  readIcon(dir: string, name: string): { bytes: Buffer; type: string } | null {
    const icon = cleanIcon(name);
    if (!icon) return null;
    try {
      const file = path.join(this.abs(dir), icon);
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > ICON_MAX) return null;
      return { bytes: readFileSync(file), type: ICON_TYPES[icon.slice(icon.lastIndexOf('.') + 1).toLowerCase()]! };
    } catch {
      return null;
    }
  }

  /** Writes a project's icon as icon.<ext> at the top of its folder, removing any earlier icon.* there. Answers its name. */
  writeIcon(dir: string, ext: string, bytes: Buffer): string {
    this.removeIcons(dir);
    const name = `icon.${ext}`;
    writeFileSync(path.join(this.abs(dir), name), bytes);
    return name;
  }

  /** Removes the icon.* images Workbench wrote at the top of a folder. */
  removeIcons(dir: string): void {
    try {
      for (const d of readdirSync(this.abs(dir), { withFileTypes: true })) {
        if (d.isFile() && /^icon\.[a-z]+$/i.test(d.name) && cleanIcon(d.name)) rmSync(path.join(this.abs(dir), d.name), { force: true });
      }
    } catch {
      // No folder: nothing to remove.
    }
  }

  /** Calls `onChange` (debounced) when anything under the root changes. */
  watch(onChange: () => void, delayMs = 300): void {
    this.unwatch();
    mkdirSync(this.root, { recursive: true });
    try {
      this.watcher = watch(this.root, { recursive: true }, (_event, name) => {
        if (typeof name === 'string' && name.split(path.sep)[0] === TRASH) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          onChange();
        }, delayMs);
      });
      this.watcher.on('error', () => this.unwatch());
    } catch {
      this.watcher = null;
    }
  }

  unwatch(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.watcher?.close();
    this.watcher = null;
  }
}
