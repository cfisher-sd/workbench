import { useState } from 'react';
import type { Settings } from '../../../shared/settings.ts';
import { SlackLink } from '../components/SlackLink.tsx';
import { TodayButton } from '../today.tsx';
import type { SlackItem, SlackKind, SlackState } from '../../../shared/slack.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';

const SECTIONS: { kind: SlackKind; title: string; none: string }[] = [
  { kind: 'mention', title: 'Mentions', none: 'No mentions waiting in the last 48 hours.' },
  { kind: 'dm', title: 'Direct messages', none: 'No DMs waiting in the last 48 hours.' },
  { kind: 'saved', title: 'Saved', none: 'Nothing saved.' },
];

/** Mentions and DMs from the last 48 hours, and saved items. Ones you replied to or marked Done fold away. */
export function SlackView({ slack, settings }: { slack: SlackState; settings: Settings }) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const now = Date.now();
  const on = settings.slack.enabled;

  const refresh = () => api.refreshSlack().then(() => setError(null), (e: Error) => setError(e.message));
  const setDone = (i: SlackItem, done: boolean) => api.slackDone(i.id, done).then(() => setError(null), (e: Error) => setError(e.message));
  const toTask = async (i: SlackItem, work = false) => {
    try {
      const title = `${i.kind === 'dm' ? `Reply to ${i.author}` : `${i.author} in ${i.channelName}`}: ${i.text.replace(/\s+/g, ' ').slice(0, 120)}`;
      const item = await api.addItem({ kind: 'task', title, notes: i.text, links: [{ type: 'url', url: i.permalink, label: `Slack: ${i.channelName || i.author}` }] });
      // Work on this: the task, then a session for it; the agent reads the thread first.
      if (work) go({ kind: 'tab', tab: 'agents', focus: `new:item:${item.id}` });
      else setNote('Added to Tasks.');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <section className="page">
      <div className="page-head">
        <h1>Slack</h1>
        <div className="row-actions">
          <span className="muted small">
            {slack.fetchedAt ? `Read ${ago(slack.fetchedAt, now)}` : 'Not read yet'}
            {slack.detail ? ` · ${slack.detail}` : ''}
          </span>
          <button type="button" className="btn small" disabled={slack.refreshing} onClick={() => void refresh()}>
            {slack.refreshing ? 'Reading Slack…' : 'Refresh'}
          </button>
        </div>
      </div>
      {!on && (
        <div className="card">
          <p>
            Reading Slack is off. Turn it on in Settings → Integrations → Slack: Workbench then reads it every {settings.slack.everyMinutes} minutes with a read-only Claude run. Refresh reads it once now.
          </p>
          <button type="button" className="btn primary small" onClick={() => go({ kind: 'settings', section: 'integrations' })}>
            Open Settings → Integrations
          </button>
        </div>
      )}
      {(error || slack.error) && <p className="error">{error ?? slack.error}</p>}
      {note && <p className="muted small">{note}</p>}
      {slack.refreshing && !slack.fetchedAt && <p className="muted">Claude is reading Slack. The first read takes a minute or so.</p>}
      {slack.fetchedAt &&
        SECTIONS.map((sec) => {
          const all = slack.items.filter((i) => i.kind === sec.kind);
          const waiting = all.filter((i) => i.handled === null);
          const handled = all.filter((i) => i.handled !== null);
          return (
            <div key={sec.kind} className="slack-section">
              <h2>
                {sec.title} {waiting.length > 0 && <span className="muted">({waiting.length})</span>}
              </h2>
              {waiting.length === 0 && <p className="muted small">{sec.none}</p>}
              <ul className="slack-list">
                {waiting.map((i) => (
                  <SlackRow key={i.id} i={i} teamId={settings.slack.teamId} now={now} onTask={() => void toTask(i)} onWork={() => void toTask(i, true)} onDone={(d) => void setDone(i, d)} />
                ))}
              </ul>
              {handled.length > 0 && (
                <details className="slack-handled">
                  <summary className="muted small">Handled ({handled.length}): you replied, or marked it Done</summary>
                  <ul className="slack-list">
                    {handled.map((i) => (
                      <SlackRow key={i.id} i={i} teamId={settings.slack.teamId} now={now} onTask={() => void toTask(i)} onWork={() => void toTask(i, true)} onDone={(d) => void setDone(i, d)} />
                    ))}
                  </ul>
                </details>
              )}
            </div>
          );
        })}
    </section>
  );
}

function SlackRow({ i, teamId, now, onTask, onWork, onDone }: { i: SlackItem; teamId: string; now: number; onTask: () => void; onWork: () => void; onDone: (done: boolean) => void }) {
  return (
    <li className="slack-row">
      <div className="slack-meta small">
        <strong>{i.author || 'Someone'}</strong>
        {i.kind !== 'dm' && i.channelName && <span className="muted"> in {i.channelName}</span>}
        <span className="muted"> · {ago(i.at, now)}</span>
        {i.handled && <span className="muted"> · {i.handled === 'replied' ? 'you replied' : 'marked done'}</span>}
      </div>
      <p className="slack-text">{i.text}</p>
      <div className="row-actions">
        <SlackLink className="btn small" permalink={i.permalink} teamId={teamId}>
          Open in Slack
        </SlackLink>
        {i.kind !== 'saved' && !i.handled && <TodayButton refId={`slack:${i.id}`} />}
        <button type="button" className="btn small" onClick={onTask}>
          Add as task
        </button>
        <button type="button" className="btn small" title="Make it a task and start an agent session on it; the agent reads the thread first" onClick={onWork}>
          Work on this
        </button>
        {i.kind !== 'saved' && i.handled !== 'replied' && (
          <button type="button" className="btn small" title="For one you answered with an emoji, in person, or elsewhere" onClick={() => onDone(i.handled !== 'done')}>
            {i.handled === 'done' ? 'Not done' : 'Done'}
          </button>
        )}
      </div>
    </li>
  );
}
