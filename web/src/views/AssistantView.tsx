import { useState } from 'react';
import type { Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import type { Proposal } from '../../../shared/proposals.ts';
import type { PlanState } from '../../../shared/plan.ts';
import { DayPlan } from '../components/DayPlan.tsx';
import { WrapUpCard } from '../components/WrapUpCard.tsx';
import type { WrapUp } from '../../../shared/wrapup.ts';
import type { PrReview } from '../../../shared/prReview.ts';
import { PrReviewPage } from '../components/PrReviewPage.tsx';
import { TodayButton } from '../today.tsx';
import type { ReviewRequest, ReviewState } from '../../../shared/reviews.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api } from '../api.ts';
import { go } from '../route.ts';
import { ago } from '../time.ts';
import { ActivityChip, NewChat, SessionList, SessionPage } from './AgentsView.tsx';

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Plan my day, the day's thread, follow-ups for finished work, tasks your chats proposed, review requests to talk through, and chats: Claude Code in a
 * folder, with no branch.
 */
export function AssistantView({ sessions, reviews, settings, items, proposals, plan, wrapups, prReviews, focus }: { sessions: Session[]; reviews: ReviewState; settings: Settings; items: readonly Item[]; proposals: readonly Proposal[]; plan: PlanState; wrapups: readonly WrapUp[]; prReviews: readonly PrReview[]; focus?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const chats = sessions.filter((s) => s.kind === 'chat');
  const starting = focus === 'new' || focus?.startsWith('item:') ? focus : null;
  const open = focus && !starting ? chats.find((x) => x.id === focus) : undefined;
  if (open) return <SessionPage s={open} item={items.find((i) => i.id === open.itemId)} />;
  const local = focus?.startsWith('review:') ? prReviews.find((r) => r.id === focus.slice(7)) : undefined;
  if (local) return <PrReviewPage r={local} />;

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
    <section className="page assistant">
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

      <DayPlan plan={plan} sessions={sessions} slackTeam={settings.slack.teamId} />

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

      {wrapups.filter((w) => w.status === 'open').map((w) => (
        <WrapUpCard key={w.id} w={w} now={now} />
      ))}

      {proposals.filter((p) => p.status === 'open').map((p) => (
        <ProposalCard key={p.id} p={p} items={items} now={now} />
      ))}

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
            <ReviewRow
              key={r.url}
              r={r}
              chat={chats.find((s) => s.pr?.url === r.url)}
              local={prReviews.find((x) => x.url === r.url && x.status !== 'failed')}
              now={now}
              busy={busy === r.url}
              onChat={() => void run(r.url, () => api.reviewChat(r.url))}
              onLocal={() => void run(`local:${r.url}`, () => api.startPrReview(r.url).then((x) => go({ kind: 'tab', tab: 'assistant', focus: `review:${x.id}` })))}
            />
          ))}
        </ul>
      )}

      {prReviews.filter((x) => !reviews.items.some((r) => r.url === x.url)).length > 0 && (
        <>
          <h2>Local reviews</h2>
          <ul className="reviews">
            {prReviews
              .filter((x) => !reviews.items.some((r) => r.url === x.url))
              .map((x) => (
                <li key={x.id} className="review-row">
                  <div>
                    <a href={`#/assistant/${encodeURIComponent(`review:${x.id}`)}`}>
                      {x.repo}#{x.number} {x.title}
                    </a>
                    <p className="muted small">{x.submitted ? 'Submitted' : x.run?.status === 'running' ? 'Agent review running' : `${x.drafts.length} draft(s)`}</p>
                  </div>
                </li>
              ))}
          </ul>
        </>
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

function ReviewRow({ r, chat, local, now, busy, onChat, onLocal }: { r: ReviewRequest; chat?: Session; local?: PrReview; now: number; busy: boolean; onChat: () => void; onLocal: () => void }) {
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
      <div className="row-actions">
        <TodayButton refId={`review:${r.url}`} />
        {chat ? (
          <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: chat.id })}>
            Open chat
          </button>
        ) : (
          <button type="button" className="btn small" disabled={busy} onClick={onChat}>
            {busy ? 'Starting…' : 'Review in chat'}
          </button>
        )}
        {local ? (
          <button type="button" className="btn small" onClick={() => go({ kind: 'tab', tab: 'assistant', focus: `review:${local.id}` })}>
            {local.run?.status === 'running' ? 'Reviewing…' : 'Open review'}
          </button>
        ) : (
          <button type="button" className="btn small" title="A worktree at its head, your sd-code-review, drafts you edit, one GitHub review" onClick={onLocal}>
            Review locally
          </button>
        )}
      </div>
    </li>
  );
}

/** A batch of tasks a chat proposed: tick what to keep, fix titles, then Add. */
function ProposalCard({ p, items, now }: { p: Proposal; items: readonly Item[]; now: number }) {
  const [keep, setKeep] = useState<Record<string, boolean>>(() => Object.fromEntries(p.rows.map((r) => [r.id, true])));
  const [titles, setTitles] = useState<Record<string, string>>(() => Object.fromEntries(p.rows.map((r) => [r.id, r.title])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = (id: string | null) => items.find((i) => i.id === id)?.title ?? 'an item that’s gone';
  const picked = p.rows.filter((r) => keep[r.id]);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="card proposal">
      <div className="session-head">
        <div>
          <strong>Proposed: {p.summary}</strong>
          <p className="muted small">
            From {p.sessionId ? <a href={`#/assistant/${encodeURIComponent(p.sessionId)}`}>{p.sessionTitle}</a> : p.sessionTitle} · {ago(p.createdAt, now)}. Nothing is added until you press Add.
          </p>
        </div>
      </div>
      <ul className="proposal-rows">
        {p.rows.map((r) => (
          <li key={r.id} className={keep[r.id] ? '' : 'off'}>
            <input type="checkbox" checked={keep[r.id] ?? false} onChange={(e) => setKeep((k) => ({ ...k, [r.id]: e.target.checked }))} aria-label="Keep" />
            <div>
              <input className="proposal-title" value={titles[r.id] ?? ''} onChange={(e) => setTitles((t) => ({ ...t, [r.id]: e.target.value }))} disabled={!keep[r.id]} />
              <p className="muted small">
                {r.addToId ? <>Adds to “{title(r.addToId)}”</> : r.parentId ? <>New task under “{title(r.parentId)}”</> : 'New task'}
                {r.due && ` · due ${r.due}`}
                {r.links.length > 0 && ` · ${r.links.map((l) => (l.type === 'jira' ? l.key : l.type === 'url' ? new URL(l.url).host : 'session')).join(', ')}`}
                {r.reason && ` · ${r.reason}`}
              </p>
              {r.notes && <p className="small proposal-notes">{r.notes}</p>}
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="error small">{error}</p>}
      <div className="row-actions">
        <button
          type="button"
          className="btn primary small"
          disabled={busy || picked.length === 0}
          onClick={() => void act(() => api.applyProposal(p.id, picked.map((r) => ({ id: r.id, title: titles[r.id] ?? r.title }))))}
        >
          Add {picked.length}
        </button>
        <button type="button" className="btn small" disabled={busy} onClick={() => void act(() => api.dismissProposal(p.id))}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
