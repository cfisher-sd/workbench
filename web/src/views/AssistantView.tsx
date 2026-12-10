import type { Session } from '../../../shared/agents.ts';
import type { Item } from '../../../shared/items.ts';
import type { Settings } from '../../../shared/settings.ts';
import { go } from '../route.ts';
import { NewChat, SessionList, SessionPage } from './AgentsView.tsx';

/** Chats: Claude Code in a folder, with no branch, for talking things through. */
export function AssistantView({ sessions, settings, items, focus }: { sessions: Session[]; settings: Settings; items: readonly Item[]; focus?: string }) {
  const chats = sessions.filter((s) => s.kind === 'chat');
  const starting = focus === 'new' || focus?.startsWith('item:') ? focus : null;
  const open = focus && !starting ? chats.find((x) => x.id === focus) : undefined;
  if (open) return <SessionPage s={open} item={items.find((i) => i.id === open.itemId)} />;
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
      <SessionList
        sessions={chats}
        repos={settings.agents.repos}
        items={items}
        workItems={[]}
        now={Date.now()}
        onError={() => {}}
        empty="No chats yet. Start one here, or with Chat on a task or initiative, to talk through code, architecture or an artifact."
      />
    </section>
  );
}
