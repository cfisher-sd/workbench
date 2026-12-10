import { useState } from 'react';
import type { Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import type { ReviewRequest, ReviewState } from '../../../shared/reviews.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';
import { ActivityChip, NewChat, SessionList, SessionPage } from './AgentsView.tsx';

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The day's thread, review requests to talk through, and chats: Claude Code in a folder, with no branch. */
export function AssistantView({ sessions, reviews, settings, items, focus }: { sessions: Session[]; reviews: ReviewState; settings: Settings; items: readonly Item[]; focus?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const chats = sessions.filter((s) => s.kind === 'chat');
  const starting = focus === 'new' || focus?.startsWith('item:') ? focus : null;
  const open = focus && !starting ? chats.find((x) => x.id === focus) : undefined;
  if (open) return <SessionPage s={open} item={items.find((i) => i.id === open.itemId)} />;

  const now = Date.now();
  const today = localDay(new Date());
  const thread = chats.find((s) => s.day === today);
  const a = settings.agents;
  const run = async (name: string, p: () => Promise<Session | unknown>) => {
    setBusy(name);
    setError(null);
    try {
      const r = await p();
      if (r && typeof r === 'object' && 'kind' in r) go({ kind: 'tab', tab: 'assistant', focus: (r as Session).id });
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };

  return (
    <section className="page">
      <div className="page-head">
        <h1>Assistant</h1>
        {!starting && (
          <button type="button" className="btn primary small" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: 'new' })}>
            New chat
          </button>
        )}
      </div>
      {starting && <NewChat key={starting} focus={starting} settings={settings} items={items} />}
      {error && <p className="error">{error}</p>}

      <div className="card today">
        {thread ? (
          <div className="session-head">
            <div className="session-title">
              <a href={`#/assistant/${encodeURIComponent(thread.id)}`}>
                <strong>{thread.title}</strong>
              </a>
              <ActivityChip s={thread} />
            </div>
            <button type="button" className="btn primary small" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: thread.id })}>
              Open
            </button>
          </div>
        ) : (
          <div className="session-head">
            <div>
              <strong>Today’s thread</strong>
              <p className="muted small">
                A chat that starts with your meetings, what’s due, new tickets, sessions and reviews, and a short briefing.{' '}
                {a.daily ? `It starts itself at ${a.dailyAt} on weekdays.` : 'Starting it on its own is off.'} Settings → Agents.
              </p>
            </div>
            <button type="button" className="btn primary small" disabled={busy !== null} onClick={() => void run('today', api.startToday)}>
              {busy === 'today' ? 'Starting…' : 'Start today’s thread'}
            </button>
          </div>
        )}
      </div>

      <div className="section-head">
        <h2>Waiting on your review ({reviews.items.length})</h2>
        <button type="button" className="btn small" disabled={reviews.refreshing || busy !== null} onClick={() => void run('refresh', api.refreshReviews)}>
          {reviews.refreshing ? 'Checking…' : 'Refresh'}
        </button>
      </div>
      {reviews.error && <p className="error small">GitHub: {reviews.error}</p>}
      {reviews.items.length === 0 ? (
        <p className="muted small">{reviews.fetchedAt ? `Nothing waiting. Checked ${ago(reviews.fetchedAt, now)}.` : 'Not checked yet.'}</p>
      ) : (
        <ul className="reviews">
          {reviews.items.map((r) => (
            <ReviewRow key={r.url} r={r} chat={chats.find((s) => s.pr?.url === r.url)} now={now} busy={busy === r.url} onChat={() => void run(r.url, () => api.reviewChat(r.url))} />
          ))}
        </ul>
      )}

      <h2>Chats</h2>
      <SessionList
        sessions={chats.filter((s) => s !== thread)}
        repos={a.repos}
        items={items}
        workItems={[]}
        now={now}
        onError={setError}
        empty="No chats yet. Start one here, or with Chat on a task or initiative, to talk through code, architecture or an artifact."
      />
    </section>
  );
}

function ReviewRow({ r, chat, now, busy, onChat }: { r: ReviewRequest; chat?: Session; now: number; busy: boolean; onChat: () => void }) {
  return (
    <li className="review-row">
      <div>
        <a href={r.url} target="_blank" rel="noreferrer">
          {r.title}
        </a>
        {r.draft && <span className="pill">draft</span>}
        <p className="muted small">
          {r.repo}#{r.number} · {r.author} · updated {ago(r.updatedAt, now)}
        </p>
      </div>
      {chat ? (
        <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: chat.id })}>
          Open chat
        </button>
      ) : (
        <button type="button" className="btn small" disabled={busy} onClick={onChat}>
          {busy ? 'Starting…' : 'Review in chat'}
        </button>
      )}
    </li>
  );
}
