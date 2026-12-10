import { describe, expect, it } from 'vitest';
import { briefingPrompt } from '../assistant.ts';
import { appSendersFrom, cleanSlackText, cleanTeamId, slackAppLink, compareTs, handledFor, mineFrom, minePrompt, normalizeSlackSettings, parsePermalink, slackItemsFrom, slackPrompt, waitingOnYou } from '../slack.ts';

const link = (c: string, ts: string) => `https://sd.enterprise.slack.com/archives/${c}/p${ts.replace('.', '')}`;

describe('Slack', () => {
  it('cleans Slack markup', () => {
    expect(cleanSlackText('Hi <@U1|Caleb>, see <#C1|eng> and <https://x.io|this> &amp; <!here> <@U2>')).toBe('Hi @Caleb, see #eng and this & @here @someone');
  });

  it('compares timestamps exactly', () => {
    expect(compareTs('1731700000.000100', '1731700000.000099')).toBeGreaterThan(0);
    expect(compareTs('1731700000.1', '1731700000.100000')).toBe(0);
    expect(compareTs('1731699999.9', '1731700000.0')).toBeLessThan(0);
  });

  it('reads channel, timestamp and thread from a permalink', () => {
    expect(parsePermalink('https://sd.enterprise.slack.com/archives/C04EWRYE8PQ/p1796865840058499?thread_ts=1796865787.941009&cid=C04EWRYE8PQ')).toEqual({
      channelId: 'C04EWRYE8PQ',
      ts: '1796865840.058499',
      threadTs: '1796865787.941009',
    });
    expect(parsePermalink(link('D1X', '1765100000.000100'))).toEqual({ channelId: 'D1X', ts: '1765100000.000100', threadTs: null });
    expect(parsePermalink('https://evil.example/archives/C1/p1765100000000100')).toBeNull();
    expect(parsePermalink('https://sd.slack.com/team/U1')).toBeNull();
    expect(mineFrom({ permalinks: [link('C1', '1765100000.000100'), 'junk', 5] })).toHaveLength(1);
    expect(mineFrom(null)).toEqual([]);
  });

  it('knows what you already handled', () => {
    const mine = [
      { channelId: 'D1', ts: '200.0', threadTs: null },
      { channelId: 'C1', ts: '300.0', threadTs: '100.0' },
      { channelId: 'C2', ts: '300.0', threadTs: null },
    ];
    // A DM: anything you wrote later in it.
    expect(handledFor({ kind: 'dm', channelId: 'D1', ts: '150.0', threadTs: null }, mine)).toBe('replied');
    expect(handledFor({ kind: 'dm', channelId: 'D1', ts: '250.0', threadTs: null }, mine)).toBeNull();
    // A top-level mention: only a reply in the thread it started.
    expect(handledFor({ kind: 'mention', channelId: 'C1', ts: '100.0', threadTs: null }, mine)).toBe('replied');
    expect(handledFor({ kind: 'mention', channelId: 'C2', ts: '100.0', threadTs: null }, mine)).toBeNull();
    expect(handledFor({ kind: 'saved', channelId: 'D1', ts: '1.0', threadTs: null }, mine)).toBeNull();
  });

  it('keeps only well-formed items with Slack links, newest first, one per DM, none of yours', () => {
    const mine = mineFrom({ permalinks: [`${link('C1', '1765000500.000000')}?thread_ts=1765000000.000100`, link('D9', '1765100000.000300')] });
    const items = slackItemsFrom(
      {
        items: [
          // The model's channel and ts are ignored: the link's win.
          { kind: 'mention', channelId: 'WRONG', channelName: '#eng', author: 'Pat', text: 'old <@U1|Caleb>', ts: '1', permalink: link('C1', '1765000000.000100') },
          { kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'new', ts: '1765100000.000100', permalink: link('D1', '1765100000.000100') },
          { kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'older in the same DM', ts: '1765090000.000100', permalink: link('D1', '1765090000.000100') },
          // A "mention" in a DM is a DM.
          { kind: 'mention', channelId: 'D2', channelName: 'Lee', author: 'Lee', text: 'hey <@U1>', ts: '1765050000.000100', permalink: link('D2', '1765050000.000100') },
          // Yours: by link, or by author id.
          { kind: 'dm', channelId: 'D9', channelName: 'Me', author: 'Me', text: 'mine', ts: '1765100000.000300', permalink: link('D9', '1765100000.000300') },
          { kind: 'mention', channelId: 'C5', channelName: '#x', author: 'Me', authorId: 'U1', text: 'mine', ts: '1765100000.000400', permalink: link('C5', '1765100000.000400') },
          { kind: 'dm', channelId: 'D3', channelName: 'Evil', author: 'X', text: 'x', ts: '1765100000.1', permalink: 'https://evil.example/archives/D3/p1765100000100000' },
          { kind: 'dm', channelId: 'D3', channelName: 'Evil', author: 'X', text: 'x', ts: '1765100000.2', permalink: 'https://slack.com.evil.example/archives/D3/p1765100000200000' },
          { kind: 'nope', channelId: 'C1', ts: '1765000000.1', permalink: link('C1', '1765000000.100000') },
        ],
      },
      mine,
      { userId: 'U1', done: new Set(['dm:D2:1765050000.000100']) },
    );
    expect(items.map((i) => i.id)).toEqual(['dm:D1:1765100000.000100', 'dm:D2:1765050000.000100', 'mention:C1:1765000000.000100']);
    expect(items[2]).toMatchObject({ text: 'old @Caleb', handled: 'replied', channelId: 'C1' });
    expect(items[1]!.handled).toBe('done');
    expect(waitingOnYou(items).map((i) => i.author)).toEqual(['Sam']);
    // When the second run failed, nothing is marked replied.
    expect(slackItemsFrom({ items: [{ kind: 'mention', channelName: '#eng', author: 'Pat', text: 't', ts: '1', permalink: link('C1', '1765000000.000100') }] }, null)[0]!.handled).toBeNull();
    expect(slackItemsFrom(null)).toEqual([]);
  });

  it('leaves apps out, and learns them for the next search', () => {
    const raw = {
      items: [
        { kind: 'dm', channelName: 'GitHub', author: 'GitHub', authorId: 'U0GH', senderEmail: '', text: 'PR merged', ts: '1', permalink: link('D5', '1765100000.000100') },
        { kind: 'dm', channelName: 'Sam', author: 'Sam', authorId: 'U0SAM', senderEmail: 'sam@example.com', text: 'hi', ts: '1', permalink: link('D6', '1765100000.000100') },
        { kind: 'saved', channelName: '#x', author: 'Jira', authorId: 'U0JIRA', senderEmail: '', text: 'kept: you saved it', ts: '1', permalink: link('C7', '1765100000.000100') },
      ],
    };
    expect(slackItemsFrom(raw).map((i) => i.author)).toEqual(['Sam', 'Jira']);
    expect(appSendersFrom(raw)).toEqual(['U0GH']);
    expect(slackPrompt('U123', new Date(), ['U0GH', 'bad id"'])).toContain('-from:<@U123> -from:<@U0GH>"');
  });

  it('asks for 48 hours, read-only, with your id when known', () => {
    const p = slackPrompt('U123', new Date('2026-12-10T12:00:00Z'));
    expect(p).toContain('<@U123>');
    expect(p).toContain(`after "${Date.parse('2026-12-08T00:00:00Z') / 1000}"`);
    expect(p).toContain('do not post, react, or change anything');
    expect(slackPrompt('', new Date())).toContain('First call slack_read_user_profile');
    expect(minePrompt('U123', new Date())).toContain('from:<@U123>');
    expect(minePrompt('', new Date())).toContain('First call slack_read_user_profile');
  });

  it('settings default off, and clamp', () => {
    expect(normalizeSlackSettings(undefined)).toEqual({ enabled: false, everyMinutes: 30, model: 'haiku', userId: '', teamId: '' });
    expect(normalizeSlackSettings({ enabled: true, everyMinutes: 1, model: 'rm -rf /', userId: 'bad' })).toEqual({ enabled: true, everyMinutes: 5, model: 'haiku', userId: '', teamId: '' });
  });

  it('goes in the morning briefing when on', () => {
    const base = { now: new Date(2026, 11, 10, 9), calendarLive: true, meetings: [], due: [], flagged: [], inbox: [], sessions: [], reviews: [] };
    const item = slackItemsFrom({ items: [{ kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'Can you look?', ts: '1765100000.100000', permalink: link('D1', '1765100000.100000') }] });
    expect(briefingPrompt({ ...base, slack: item }, '/d')).toContain('- DM from Sam: “Can you look?”');
    expect(briefingPrompt({ ...base, slack: null }, '/d')).not.toContain('Slack mentions');
  });
});

describe('slackAppLink', () => {
  const link = 'https://acme.slack.com/archives/C0123ABCD/p1765400000123456';
  it('opens a message in the app when the workspace id is known', () => {
    expect(slackAppLink(link, 'T01ABCDEF')).toBe('slack://channel?team=T01ABCDEF&id=C0123ABCD&message=1765400000.123456');
    expect(slackAppLink(`${link}?thread_ts=1765300000.000100&cid=C0123ABCD`, 't01abcdef')).toBe('slack://channel?team=T01ABCDEF&id=C0123ABCD&message=1765400000.123456&thread_ts=1765300000.000100');
  });

  it('leaves the web link alone without a good id or a message link', () => {
    expect(slackAppLink(link, '')).toBeNull();
    expect(slackAppLink(link, 'not-an-id')).toBeNull();
    expect(slackAppLink('https://example.com/archives/C0123ABCD/p1765400000123456', 'T01ABCDEF')).toBeNull();
  });

  it('keeps only workspace ids in settings', () => {
    expect(cleanTeamId(' t01abcdef ')).toBe('T01ABCDEF');
    expect(cleanTeamId('E0ABCDEFG')).toBe('E0ABCDEFG');
    expect(cleanTeamId('U06JP14DN74')).toBe('');
    expect(normalizeSlackSettings({ teamId: 'T01ABCDEF' }).teamId).toBe('T01ABCDEF');
    expect(normalizeSlackSettings({}).teamId).toBe('');
  });
});
