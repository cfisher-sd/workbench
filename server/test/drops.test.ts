import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanDropName, placeDrop } from '../src/drops.ts';
import { Git } from '../src/git.ts';

// Files dropped or pasted on an agent's terminal: the worktree's own file when it's exactly that one,
// else a copy in the data folder, kept a week.

let dir: string;
let tree: string;
const git = new Git();
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'wb-drops-'));
  tree = path.join(dir, 'tree');
  mkdirSync(path.join(tree, 'Code', 'View'), { recursive: true });
  writeFileSync(path.join(tree, 'Code', 'View', 'Bar.cs'), 'class Bar {}\n');
  writeFileSync(path.join(tree, 'Code', 'Same.cs'), 'one\n');
  mkdirSync(path.join(tree, 'Other'));
  writeFileSync(path.join(tree, 'Other', 'Same.cs'), 'one\n');
  execFileSync('git', ['init', '-q', '-b', 'main', tree], { env });
  execFileSync('git', ['-C', tree, 'add', '.'], { env });
  execFileSync('git', ['-C', tree, 'commit', '-q', '-m', 'first'], { env });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const drop = (name: string, bytes: string, now?: number) => placeDrop({ git, dataDir: path.join(dir, 'data'), sessionId: 's1', worktree: tree, name, bytes: Buffer.from(bytes), now });

describe('placeDrop', () => {
  it('answers the worktree’s own file when it’s exactly that one', async () => {
    expect(await drop('Bar.cs', 'class Bar {}\n')).toEqual({ path: path.join(tree, 'Code', 'View', 'Bar.cs'), copied: false });
  });

  it('saves a copy when the file isn’t in the worktree, differs, or matches more than one', async () => {
    for (const [name, bytes] of [['shot.png', 'png'], ['Bar.cs', 'class Bar { changed }\n'], ['Same.cs', 'one\n']] as const) {
      const got = await drop(name, bytes);
      expect(got.copied).toBe(true);
      expect(got.path.startsWith(path.join(dir, 'data', 'drops', 's1'))).toBe(true);
      expect(path.basename(got.path)).toBe(name);
      expect(readFileSync(got.path, 'utf8')).toBe(bytes);
    }
  });

  it('clears copies older than a week', async () => {
    const old = await drop('old.txt', 'x', Date.now() - 9 * 24 * 3600 * 1000);
    const then = new Date(Date.now() - 9 * 24 * 3600 * 1000);
    utimesSync(path.dirname(old.path), then, then);
    await drop('new.txt', 'y');
    expect(existsSync(path.dirname(old.path))).toBe(false);
  });
});

describe('cleanDropName', () => {
  it('keeps only a plain file name', () => {
    expect(cleanDropName('../../etc/passwd')).toBe('passwd');
    expect(cleanDropName('C:\\x\\y.png')).toBe('y.png');
    expect(cleanDropName('.env')).toBe('env');
    expect(cleanDropName('a\nb.txt')).toBe('ab.txt');
    expect(cleanDropName('')).toBe('file');
    expect(cleanDropName(undefined)).toBe('file');
  });
});
