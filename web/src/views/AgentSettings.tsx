import { useState } from 'react';
import { defaultChatFolder, type PermissionMode, type Repo } from '../../../shared/agents.ts';
import type { Settings } from '../../../shared/settings.ts';

type Save = (s: Settings) => Promise<void>;

const MODES: { id: PermissionMode; label: string }[] = [
  { id: 'default', label: 'Claude Code’s default (asks before edits and commands)' },
  { id: 'acceptEdits', label: 'Accept edits (asks before commands)' },
  { id: 'auto', label: 'Auto (approves routine calls itself)' },
  { id: 'manual', label: 'Manual (asks for everything)' },
  { id: 'plan', label: 'Plan (reads and talks; asks before changing anything)' },
];

/** Settings → Agents: how Claude Code opens, chats, and the checkouts the projects have (set in each project). */
export function AgentSettings({ settings, save }: { settings: Settings; save: Save }) {
  const a = settings.agents;
  return (
    <>
      <div className="card">
        <h2>Claude Code</h2>
        <div className="form-grid">
          <label htmlFor="ag-mode">Permission mode</label>
          <select id="ag-mode" value={a.permissionMode} onChange={(e) => void save({ ...settings, agents: { ...a, permissionMode: e.target.value as PermissionMode } })}>
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small">Claude runs in a terminal inside Workbench, on each session’s page. Approvals and questions show there, and light the Agents tab red.</p>
      </div>
      <ChatSettings settings={settings} save={save} />
      <Checkouts repos={a.repos} />
    </>
  );
}

/** Where the checkouts come from now: each project's environments. Listed here so you can find them. */
function Checkouts({ repos }: { repos: Repo[] }) {
  return (
    <div className="card">
      <h2>Checkouts</h2>
      <p className="muted small">Each project says where its agents work, in its Setup (Environments). They’re kept in the project’s folder, in environments.md.</p>
      {repos.length === 0 ? (
        <p className="muted small">No project has any yet.</p>
      ) : (
        <ul className="plain-list">
          {repos.map((r) => (
            <li key={r.id}>
              <strong>{r.name}</strong> <span className="muted small">{r.kind === 'unity' ? 'Unity checkout' : 'web app'}{r.hostsWorktrees ? `, up to ${r.worktreeLimit} worktrees` : ''}</span> <code className="path">{r.path}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Where chats start, and how much they may do. */
function ChatSettings({ settings, save }: { settings: Settings; save: Save }) {
  const a = settings.agents;
  const [folder, setFolder] = useState(a.chatFolder);
  const [error, setError] = useState<string | null>(null);
  const fallback = defaultChatFolder({ ...a, chatFolder: '' });
  const saveFolder = async () => {
    const f = folder.trim();
    if (f && !f.startsWith('/')) {
      setError('Use a full path, starting with /.');
      return;
    }
    setError(null);
    await save({ ...settings, agents: { ...a, chatFolder: f } });
  };
  return (
    <div className="card">
      <h2>Chats</h2>
      <div className="form-grid">
        <label htmlFor="ag-chat-folder">Chat folder</label>
        <input id="ag-chat-folder" value={folder} onChange={(e) => setFolder(e.target.value)} onBlur={() => void saveFolder()} placeholder={fallback ?? 'Your home folder'} />
        <label htmlFor="ag-daily">Today’s thread</label>
        <div className="row-actions">
          <label className="check">
            <input id="ag-daily" type="checkbox" checked={a.daily} onChange={(e) => void save({ ...settings, agents: { ...a, daily: e.target.checked } })} /> Start it on weekdays at
          </label>
          <input type="time" aria-label="Time" value={a.dailyAt} disabled={!a.daily} onChange={(e) => e.target.value && void save({ ...settings, agents: { ...a, dailyAt: e.target.value } })} />
        </div>
        <label htmlFor="ag-queue">Work queue</label>
        <label className="check">
          <input id="ag-queue" type="checkbox" checked={a.queue} onChange={(e) => void save({ ...settings, agents: { ...a, queue: e.target.checked } })} /> Start work items marked ready by themselves, as their environments come free
        </label>
        <label htmlFor="ag-chat-mode">Permission mode</label>
        <select id="ag-chat-mode" value={a.chatPermissionMode} onChange={(e) => void save({ ...settings, agents: { ...a, chatPermissionMode: e.target.value as PermissionMode } })}>
          {MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <label htmlFor="ag-plan-model">Plan my day model</label>
        <select id="ag-plan-model" value={a.planModel} onChange={(e) => void save({ ...settings, agents: { ...a, planModel: e.target.value } })}>
          {[...new Set(['sonnet', 'opus', 'haiku', a.planModel])].map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="error small">{error}</p>}
      <p className="muted small">A chat is Claude Code in a folder with no branch, for talking through code, architecture or an artifact. Empty folder means the one holding your first repo{fallback ? ` (${fallback})` : ''}, so Claude can read every repo in it.</p>
    </div>
  );
}
