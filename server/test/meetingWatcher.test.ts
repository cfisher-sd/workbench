import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { occurrenceKey, type Meeting } from '../../shared/meetings.ts';
import { defaultMeetingSettings } from '../../shared/settings.ts';
import { Db } from '../src/db.ts';
import { MeetingWatcher } from '../src/meetingWatcher.ts';

const MIN = 60_000;
// A Wednesday, 10 am local: inside work hours.
const T = new Date(2026, 11, 9, 10, 0).getTime();

let dir: string;
let db: Db;
let now: number;
let notices: string[];
let sounds: string[];

function meeting(id: string, startMin: number): Meeting {
  return { id, title: id, start: new Date(T + startMin * MIN).toISOString(), end: new Date(T + (startMin + 30) * MIN).toISOString(), allDay: false, responseStatus: 'accepted' };
}

function watcher(items: Meeting[], settings = defaultMeetingSettings()) {
  return new MeetingWatcher({
    db,
    meetings: () => items,
    settings: () => settings,
    publishWarning: () => {},
    publishAlerts: () => {},
    notify: async (n) => {
      notices.push(n.subtitle ?? '');
    },
    play: async (s) => {
      sounds.push(s);
    },
    now: () => now,
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'workbench-watch-'));
  db = Db.open(dir);
  now = T;
  notices = [];
  sounds = [];
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe('MeetingWatcher', () => {
  it('warns once at 10 and once at 2 minutes, with the matching sounds', async () => {
    const w = watcher([meeting('a', 10)]);
    expect((await w.tick()).map((x) => x.level)).toEqual(['first']);
    expect(await w.tick()).toEqual([]);
    now = T + 8 * MIN;
    expect((await w.tick()).map((x) => x.level)).toEqual(['final']);
    expect(sounds).toEqual(['Glass', 'Hero']);
    expect(notices).toEqual(['a in 10 min', 'a in 2 min']);
  });

  it('remembers what fired across a restart', async () => {
    await watcher([meeting('a', 10)]).tick();
    const again = watcher([meeting('a', 10)]);
    await again.load();
    expect(await again.tick()).toEqual([]);
  });

  it('stays silent for a dismissed or joined warning', async () => {
    const m = meeting('a', 10);
    const w = watcher([m]);
    await w.join(occurrenceKey(m));
    expect(await w.tick()).toEqual([]);
    now = T + 8 * MIN;
    expect(await w.tick()).toEqual([]);
    expect(sounds).toEqual([]);
  });

  it('sounds again when a snooze ends', async () => {
    const m = meeting('a', 5);
    const w = watcher([m]);
    await w.tick();
    await w.snooze(occurrenceKey(m), T + MIN);
    now = T + 30_000;
    expect(await w.tick()).toEqual([]);
    now = T + MIN + 1000;
    expect((await w.tick()).map((x) => x.level)).toEqual(['first']);
    expect(sounds).toHaveLength(2);
  });

  it('keeps quiet meetings off the speaker and out of notifications', async () => {
    const late = { ...meeting('late', 0), start: new Date(2026, 11, 9, 21, 0).toISOString(), end: new Date(2026, 11, 9, 21, 30).toISOString() };
    now = Date.parse(late.start) - 9 * MIN;
    const w = watcher([late]);
    expect(await w.tick()).toHaveLength(1);
    expect(sounds).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('refuses bad keys and long snoozes', async () => {
    const w = watcher([]);
    await expect(w.dismiss('junk')).rejects.toThrow();
    await expect(w.snooze(occurrenceKey(meeting('a', 5)), T + 2 * 3_600_000)).rejects.toThrow(/hour/);
  });
});
