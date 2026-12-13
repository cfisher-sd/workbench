import { useState } from 'react';
import { cleanDirs, defaultChatFolder, slugify, type PermissionMode, type Repo } from '../../../shared/agents.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api } from '../api.ts';

type Save = (s: Settings) => Promise<void>;

const MODES: { id: PermissionMode; label: string }[] = [
  { id: 'default', label: 'Claude Code’s default (asks before edits and commands)' },
  { id: 'acceptEdits', label: 'Accept edits (asks before commands)' },
  { id: 'auto', label: 'Auto (approves routine calls itself)' },
  { id: 'manual', label: 'Manual (asks for everything)' },
  { id: 'plan', label: 'Plan (reads and talks; asks before changing anything)' },
];

/** Settings → Agents: the repos sessions work in, and how Claude Code opens. */
export function AgentSettings({ settings, save }: { settings: Settings; save: Save }) {
  const a = settings.agents;
  const setRepos = (repos: Repo[]) => save({ ...settings, agents: { ...a, repos } });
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
      {a.repos.map((r) => (
        <RepoCard key={r.id} repo={r} onSave={(next) => setRepos(a.repos.map((x) => (x.id === r.id ? next : x)))} onRemove={() => setRepos(a.repos.filter((x) => x.id !== r.id))} />
      ))}
      <AddRepo existing={a.repos} onAdd={(r) => setRepos([...a.repos, r])} />
    </>
  );
}

function RepoCard({ repo, onSave, onRemove }: { repo: Repo; onSave: (r: Repo) => Promise<void>; onRemove: () => Promise<void> }) {
  const [draft, setDraft] = useState(repo);
  const [dirsText, setDirsText] = useState(repo.defaultDirs.join('\n'));
  const [presetsText, setPresetsText] = useState(repo.presets.map((p) => `${p.name}: ${p.dirs.join(', ')}`).join('\n'));
  const [saved, setSaved] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const set = (p: Partial<Repo>) => {
    setDraft({ ...draft, ...p });
    setSaved(false);
  };
  const submit = async () => {
    const presets = presetsText
      .split('\n')
      .map((l) => l.split(':'))
      .filter((p) => p.length >= 2 && p[0]!.trim())
      .map(([name, dirs]) => ({ name: name!.trim(), dirs: cleanDirs(dirs!.split(',').map((d) => d.trim())) }))
      .filter((p) => p.dirs.length > 0);
    await onSave({ ...draft, defaultDirs: cleanDirs(dirsText.split(/[\n,]+/).map((d) => d.trim())), presets });
    setSaved(true);
  };
  return (
    <div className="card">
      <h2>
        {repo.name} <span className="muted small">{repo.hostsWorktrees ? 'makes worktrees' : 'listed only'}</span>
      </h2>
      <div className="form-grid">
        <span>Checkout</span>
        <code className="path">{repo.path}</code>
        <label htmlFor={`r-${repo.id}-name`}>Name</label>
        <input id={`r-${repo.id}-name`} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        <label htmlFor={`r-${repo.id}-unity`}>Unity project</label>
        <input id={`r-${repo.id}-unity`} value={draft.unityProject} placeholder="CubeUnity (leave empty if none)" onChange={(e) => set({ unityProject: e.target.value })} />
        <label htmlFor={`r-${repo.id}-server`}>Server solution</label>
        <input id={`r-${repo.id}-server`} value={draft.serverProject} placeholder="Backend/CubeBackend.sln (opened in Rider when testing)" onChange={(e) => set({ serverProject: e.target.value })} />
        <label htmlFor={`r-${repo.id}-app`}>Web app</label>
        <input id={`r-${repo.id}-app`} value={draft.appUrl} placeholder="http://localhost:4646 (the app it serves, if any)" onChange={(e) => set({ appUrl: e.target.value })} />
        <span>Agent in place</span>
        <label className="check">
          <input type="checkbox" checked={draft.agentBranch === 'current'} onChange={(e) => set({ agentBranch: e.target.checked ? 'current' : 'new' })} /> An agent working directly here stays on the checkout’s branch (no branch of its own)
        </label>
        <span>Worktrees</span>
        <label className="check">
          <input type="checkbox" checked={draft.hostsWorktrees} onChange={(e) => set({ hostsWorktrees: e.target.checked })} /> New sessions make worktrees from this checkout
        </label>
        {draft.hostsWorktrees && (
          <>
            <label htmlFor={`r-${repo.id}-root`}>Worktree folder</label>
            <input id={`r-${repo.id}-root`} value={draft.worktreeRoot} placeholder={`${repo.path}-worktrees`} onChange={(e) => set({ worktreeRoot: e.target.value })} />
            <label htmlFor={`r-${repo.id}-base`}>Base branch</label>
            <input id={`r-${repo.id}-base`} value={draft.base} onChange={(e) => set({ base: e.target.value })} />
            <label htmlFor={`r-${repo.id}-prefix`}>Branch prefix</label>
            <input id={`r-${repo.id}-prefix`} value={draft.branchPrefix} placeholder="cfish/" onChange={(e) => set({ branchPrefix: e.target.value })} />
            <span>Sparse</span>
            <label className="check">
              <input type="checkbox" checked={draft.sparse} onChange={(e) => set({ sparse: e.target.checked })} /> Check out only some folders (for a big repo)
            </label>
            {draft.sparse && (
              <>
                <label htmlFor={`r-${repo.id}-dirs`}>Default folders</label>
                <textarea id={`r-${repo.id}-dirs`} rows={4} value={dirsText} onChange={(e) => (setDirsText(e.target.value), setSaved(false))} placeholder="One per line" />
                <label htmlFor={`r-${repo.id}-presets`}>Presets</label>
                <textarea
                  id={`r-${repo.id}-presets`}
                  rows={3}
                  value={presetsText}
                  onChange={(e) => (setPresetsText(e.target.value), setSaved(false))}
                  placeholder="Backend: Backend, SharedDlls, Tools"
                />
              </>
            )}
          </>
        )}
      </div>
      <div className="row-actions">
        <button type="button" className="btn primary small" onClick={() => void submit()}>
          Save
        </button>
        {saved && <span className="ok small">Saved.</span>}
        {confirm ? (
          <>
            <button type="button" className="btn danger small" onClick={() => void onRemove()}>
              Remove from Workbench
            </button>
            <button type="button" className="btn small" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <span className="muted small">Nothing on disk changes.</span>
          </>
        ) : (
          <button type="button" className="btn small" onClick={() => setConfirm(true)}>
            Remove…
          </button>
        )}
      </div>
    </div>
  );
}

function AddRepo({ existing, onAdd }: { existing: Repo[]; onAdd: (r: Repo) => Promise<void> }) {
  const [path, setPath] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const add = async () => {
    const p = path.trim().replace(/\/+$/, '');
    const r = await api.checkRepo(p);
    if (!r.ok) return setMsg({ ok: false, text: r.message });
    const name = p.split('/').pop() ?? 'repo';
    let id = slugify(name);
    for (let n = 2; existing.some((x) => x.id === id); n++) id = `${slugify(name)}-${n}`;
    await onAdd({ id, name, path: p, hostsWorktrees: true, worktreeRoot: '', base: 'main', branchPrefix: '', sparse: false, defaultDirs: [], presets: [], unityProject: '', serverProject: '', appUrl: '', agentBranch: 'new' as const });
    setPath('');
    setMsg({ ok: true, text: `${r.message} Added; set it up above.` });
  };
  return (
    <div className="card">
      <h2>Add a repo</h2>
      <div className="add-row wrap">
        <input aria-label="Checkout folder" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/Developer/repo" />
        <button type="button" className="btn primary" disabled={!path.trim()} onClick={() => void add()}>
          Add
        </button>
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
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
