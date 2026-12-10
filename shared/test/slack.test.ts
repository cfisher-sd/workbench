import { describe, expect, it } from 'vitest';
import { briefingPrompt } from '../assistant.ts';
import { cleanSlackText, compareTs, handledFor, normalizeSlackSettings, slackItemsFrom, slackPrompt, waitingOnYou } from '../slack.ts';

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

  it('knows what you already handled', () => {
    const mine = [
      { channelId: 'D1', ts: '200.0', threadTs: null },
      { channelId: 'C1', ts: '300.0', threadTs: '100.0' },
      { channelId: 'C2', ts: '300.0', threadTs: null },
    ];
    // A DM: anything you wrote later in it.
    expect(handledFor({ kind: 'dm', channelId: 'D1', ts: '150.0', threadTs: null, myReaction: null }, mine)).toBe('replied');
    expect(handledFor({ kind: 'dm', channelId: 'D1', ts: '250.0', threadTs: null, myReaction: null }, mine)).toBeNull();
    // A top-level mention: only a reply in the thread it started.
    expect(handledFor({ kind: 'mention', channelId: 'C1', ts: '100.0', threadTs: null, myReaction: null }, mine)).toBe('replied');
    expect(handledFor({ kind: 'mention', channelId: 'C2', ts: '100.0', threadTs: null, myReaction: null }, mine)).toBeNull();
    expect(handledFor({ kind: 'mention', channelId: 'C2', ts: '100.0', threadTs: null, myReaction: '✅' }, mine)).toBe('reacted');
    expect(handledFor({ kind: 'saved', channelId: 'D1', ts: '1.0', threadTs: null, myReaction: '✅' }, mine)).toBeNull();
  });

  it('keeps only well-formed items with Slack links, newest first', () => {
    const items = slackItemsFrom({
      items: [
        { kind: 'mention', channelId: 'C1', channelName: '#eng', author: 'Pat', text: 'old <@U1|Caleb>', ts: '1765000000.000100', permalink: link('C1', '1765000000.000100'), threadTs: null, myReaction: null },
        { kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'new', ts: '1765100000.000100', permalink: link('D1', '1765100000.000100') },
        { kind: 'dm', channelId: 'D2', channelName: 'Evil', author: 'X', text: 'x', ts: '1765100000.1', permalink: 'https://evil.example/x' },
        { kind: 'dm', channelId: 'D3', channelName: 'Evil', author: 'X', text: 'x', ts: '1765100000.2', permalink: 'https://slack.com.evil.example/x' },
        { kind: 'nope', channelId: 'C1', ts: '1765000000.1', permalink: link('C1', '1') },
        { kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'dup', ts: '1765100000.000100', permalink: link('D1', '1765100000.000100') },
      ],
      mine: [{ channelId: 'C1', ts: '1765000500.0', threadTs: '1765000000.000100' }],
    });
    expect(items.map((i) => i.id)).toEqual(['dm:D1:1765100000.000100', 'mention:C1:1765000000.000100']);
    expect(items[1]).toMatchObject({ text: 'old @Caleb', handled: 'replied' });
    expect(waitingOnYou(items).map((i) => i.author)).toEqual(['Sam']);
    expect(slackItemsFrom(null)).toEqual([]);
  });

  it('asks for 48 hours, read-only, with your id when known', () => {
    const p = slackPrompt('U123', new Date('2026-12-10T12:00:00Z'));
    expect(p).toContain('<@U123>');
    expect(p).toContain('on or after 2026-12-08');
    expect(p).toContain('do not post, react, or change anything');
    expect(slackPrompt('', new Date())).toContain('First call slack_read_user_profile');
  });

  it('settings default off, and clamp', () => {
    expect(normalizeSlackSettings(undefined)).toEqual({ enabled: false, everyMinutes: 10, model: 'haiku', userId: '' });
    expect(normalizeSlackSettings({ enabled: true, everyMinutes: 1, model: 'rm -rf /', userId: 'bad' })).toEqual({ enabled: true, everyMinutes: 5, model: 'haiku', userId: '' });
  });

  it('goes in the morning briefing when on', () => {
    const base = { now: new Date(2026, 11, 10, 9), calendarLive: true, meetings: [], due: [], flagged: [], inbox: [], sessions: [], reviews: [] };
    const item = slackItemsFrom({ items: [{ kind: 'dm', channelId: 'D1', channelName: 'Sam', author: 'Sam', text: 'Can you look?', ts: '1765100000.1', permalink: link('D1', '1765100000.1') }] });
    expect(briefingPrompt({ ...base, slack: item }, '/d')).toContain('- DM from Sam: “Can you look?”');
    expect(briefingPrompt({ ...base, slack: null }, '/d')).not.toContain('Slack mentions');
  });
});
