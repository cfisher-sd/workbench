import { useEffect, useState } from 'react';
import { cleanDirs, slugify } from '../../../shared/agents.ts';
import { DEFAULT_LIMIT, factories, hardEnvs, MAX_LIMIT, type Environment, type Factory, type HardEnv, type HardType } from '../../../shared/projectEnvs.ts';
import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';
import { useAction } from '../useAction.ts';
import { Dialog } from './ItemDialogs.tsx';

export const TYPE_NAME = { unity: 'Unity checkout', web: 'Web app', worktrees: 'Worktrees' } as const;

/** What each type does, said once where you pick it. */
const TYPE_LEAD = {
  unity: 'A checkout you open in Unity. An agent there gets a branch of its own and can use the Unity tools. One agent at a time.',
  web: 'A checkout serving a web app. An agent there stays on its branch (main, say). One agent at a time.',
  worktrees: 'Makes a worktree of one of the checkouts for each agent, on a branch of its own, and removes it when its work is done. Never opened in Unity.',
} as const;

/** An environment being edited: its folders as text, and a key that stays put while its id is still to be made. */
type Draft = { key: string; isNew: boolean; env: Environment; sparseText: string; presetsText: string };

let nextKey = 0;
const draftOf = (env: Environment, isNew = false): Draft => ({
  key: `k${nextKey++}`,
  isNew,
  env,
  sparseText: env.type === 'worktrees' ? env.sparse.join('\n') : '',
  presetsText: env.type === 'worktrees' ? env.presets.map((p) => `${p.name}: ${p.dirs.join(', ')}`).join('\n') : '',
});

const newHard = (type: HardType): HardEnv => ({ id: '', type, name: '', path: '', unityProject: '', serverProject: '', url: '', test: '', base: 'main', prefix: '' });
const newFactory = (from: string): Factory => ({ id: '', type: 'worktrees', name: '', from, folder: '', limit: DEFAULT_LIMIT, sparse: [], presets: [] });

/** The project's environments: its checkouts and worktree factories, added and edited here, saved to its environments.md. */
export function ProjectEnvironmentsDialog({ project, close, openId }: { project: Item; close: () => void; openId?: string }) {
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    api.projectEnvironments(project.id).then(
      (p) => {
        const ds = p.environments.map((e) => draftOf(e));
        setDrafts(ds);
        if (openId) setOpen(ds.find((d) => d.env.id === openId)?.key ?? null);
      },
      (e: Error) => setLoadError(e.message),
    );
  }, [project.id]);
  const list = drafts ?? [];
  const hard = list.filter((d) => d.env.type !== 'worktrees');
  const set = (key: string, p: Partial<Draft> & { env?: Environment }) => setDrafts(list.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const add = (d: Draft) => {
    setDrafts([...list, d]);
    setOpen(d.key);
  };
  // A checkout's worktree factory points at it by its key until it's saved.
  const refOf = (d: Draft) => (d.isNew ? d.key : d.env.id);
  const withoutFactory = hard.filter((h) => !list.some((d) => d.env.type === 'worktrees' && d.env.from === refOf(h)));
  const save = () =>
    void run(async () => {
      const taken = new Set<string>();
      const ids = new Map<string, string>();
      for (const d of list) if (!d.isNew) taken.add(d.env.id);
      for (const d of list) {
        if (!d.isNew) continue;
        const e = d.env;
        const ref = e.type === 'worktrees' ? e.from : '';
        const from = e.type === 'worktrees' ? (hard.find((h) => refOf(h) === ref)?.env.name ?? ref) : '';
        const base = slugify(e.name || (e.type === 'worktrees' ? `${from}-worktrees` : e.path.split('/').filter(Boolean).pop() || 'env'), 36);
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
        taken.add(id);
        ids.set(d.key, id);
      }
      const envs: Environment[] = list.map((d) => {
        const id = d.isNew ? ids.get(d.key)! : d.env.id;
        if (d.env.type !== 'worktrees') return { ...d.env, id, name: d.env.name.trim() || id };
        const from = ids.get(d.env.from) ?? d.env.from;
        const presets = d.presetsText
          .split('\n')
          .map((l) => l.split(':'))
          .filter((p) => p.length >= 2 && p[0]!.trim())
          .map(([name, dirs]) => ({ name: name!.trim(), dirs: cleanDirs(dirs!.split(',').map((x) => x.trim())) }))
          .filter((p) => p.dirs.length > 0);
        return { ...d.env, id, from, name: d.env.name.trim() || `Worktrees of ${from}`, sparse: cleanDirs(d.sparseText.split(/[\n,]+/).map((x) => x.trim())), presets };
      });
      for (const e of envs) {
        if (e.type === 'worktrees') continue;
        const r = await api.checkRepo(e.path);
        if (!r.ok) throw new Error(`${e.name}. ${r.message}`);
      }
      const saved = await api.saveProjectEnvironments(project.id, envs);
      setDrafts(saved.environments.map((e) => draftOf(e)));
      setOpen(null);
      close();
    });
  const remove = (d: Draft) => {
    // A checkout's factory goes with it.
    setDrafts(list.filter((x) => x.key !== d.key && !(x.env.type === 'worktrees' && x.env.from === refOf(d))));
  };
  return (
    <Dialog title={`${project.title}’s environments`} close={close} onSubmit={save} wide>
      <p className="muted small">
        Where this project’s agents work. Kept in <code>environments.md</code> in its folder, so you can edit that too. A checkout belongs to one project.
      </p>
      {loadError && <p className="error small">{loadError}</p>}
      {drafts === null && !loadError && <p className="muted small">Reading it…</p>}
      {drafts && list.length === 0 && <p className="muted">None yet. Without one, its threads can still chat, but no agent can start.</p>}
      <ul className="env-edit-list">
        {list.map((d) => {
          const e = d.env;
          const isOpen = open === d.key;
          const from = e.type === 'worktrees' ? hard.find((h) => refOf(h) === e.from) : null;
          const title = e.type === 'worktrees' ? e.name || `Worktrees of ${from?.env.name || 'a checkout'}` : e.name || e.path.split('/').filter(Boolean).pop() || `New ${TYPE_NAME[e.type].toLowerCase()}`;
          return (
            <li key={d.key} className={`env-edit${isOpen ? ' is-open' : ''}`}>
              <button type="button" className="env-edit-head" onClick={() => setOpen(isOpen ? null : d.key)} aria-expanded={isOpen}>
                <span className={`env-type type-${e.type}`}>{TYPE_NAME[e.type]}</span>
                <strong>{title}</strong>
                <span className="muted small">{e.type === 'worktrees' ? `up to ${e.limit} at once` : e.path || 'no folder yet'}</span>
              </button>
              {isOpen && (
                <div className="env-edit-body">
                  <p className="muted small">{TYPE_LEAD[e.type]}</p>
                  {e.type === 'worktrees' ? (
                    <FactoryFields d={d} hard={hard} refOf={refOf} set={(p) => set(d.key, p)} />
                  ) : (
                    <HardFields d={d} env={e} set={(p) => set(d.key, p)} />
                  )}
                  <div className="row-actions">
                    {!d.isNew && <span className="muted small">Its id is {e.id}.</span>}
                    <button type="button" className="btn small" onClick={() => remove(d)}>
                      Remove
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {drafts && (
        <div className="env-add">
          <button type="button" className="btn small" onClick={() => add(draftOf(newHard('unity'), true))}>
            Add a Unity checkout
          </button>
          <button type="button" className="btn small" onClick={() => add(draftOf(newHard('web'), true))}>
            Add a web app
          </button>
          <button type="button" className="btn small" disabled={withoutFactory.length === 0} title={withoutFactory.length === 0 ? (hard.length === 0 ? 'Add a checkout first; worktrees are made from one.' : 'Every checkout has its worktrees already.') : undefined} onClick={() => add(draftOf(newFactory(refOf(withoutFactory[0]!)), true))}>
            Add worktrees
          </button>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy || drafts === null}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Dialog>
  );
}

function HardFields({ d, env, set }: { d: Draft; env: HardEnv; set: (p: Partial<Draft>) => void }) {
  const put = (p: Partial<HardEnv>) => set({ env: { ...env, ...p } });
  const k = d.key;
  return (
    <div className="form-grid">
      <label htmlFor={`${k}-path`}>Folder</label>
      <input id={`${k}-path`} value={env.path} placeholder="/Users/you/Developer/repo" onChange={(e) => put({ path: e.target.value.trim() })} />
      <label htmlFor={`${k}-name`}>Name</label>
      <input id={`${k}-name`} value={env.name} placeholder={env.path.split('/').filter(Boolean).pop() || 'cube'} onChange={(e) => put({ name: e.target.value })} />
      {env.type === 'unity' ? (
        <>
          <label htmlFor={`${k}-unity`}>Unity project</label>
          <input id={`${k}-unity`} value={env.unityProject} placeholder="CubeUnity" onChange={(e) => put({ unityProject: e.target.value })} />
          <label htmlFor={`${k}-server`}>Server solution</label>
          <input id={`${k}-server`} value={env.serverProject} placeholder="Backend/CubeBackend.sln (run here, opened in Rider)" onChange={(e) => put({ serverProject: e.target.value })} />
        </>
      ) : (
        <>
          <label htmlFor={`${k}-url`}>Address</label>
          <input id={`${k}-url`} value={env.url} placeholder="http://localhost:4646" onChange={(e) => put({ url: e.target.value.trim() })} />
        </>
      )}
      <label htmlFor={`${k}-test`}>Tests</label>
      <input id={`${k}-test`} value={env.test} placeholder={env.type === 'unity' ? 'dotnet test of the server solution' : 'npm test'} onChange={(e) => put({ test: e.target.value })} />
      <label htmlFor={`${k}-base`}>Base branch</label>
      <input id={`${k}-base`} value={env.base} placeholder="main" onChange={(e) => put({ base: e.target.value.trim() })} />
      <label htmlFor={`${k}-prefix`}>Branch prefix</label>
      <input id={`${k}-prefix`} value={env.prefix} placeholder="you/" onChange={(e) => put({ prefix: e.target.value.trim() })} />
    </div>
  );
}

function FactoryFields({ d, hard, refOf, set }: { d: Draft; hard: Draft[]; refOf: (d: Draft) => string; set: (p: Partial<Draft>) => void }) {
  const env = d.env as Factory;
  const put = (p: Partial<Factory>) => set({ env: { ...env, ...p } });
  const k = d.key;
  const from = hard.find((h) => refOf(h) === env.from);
  const source = from?.env.type !== 'worktrees' ? (from?.env as HardEnv | undefined) : undefined;
  return (
    <div className="form-grid">
      <label htmlFor={`${k}-from`}>Of</label>
      <select id={`${k}-from`} value={env.from} onChange={(e) => put({ from: e.target.value })}>
        {!from && <option value={env.from}>{env.from} (not here any more)</option>}
        {hard.map((h) => (
          <option key={h.key} value={refOf(h)}>
            {h.env.name || (h.env as HardEnv).path.split('/').filter(Boolean).pop() || 'the new checkout'}
          </option>
        ))}
      </select>
      <label htmlFor={`${k}-name`}>Name</label>
      <input id={`${k}-name`} value={env.name} placeholder={`Worktrees of ${source?.name || 'it'}`} onChange={(e) => put({ name: e.target.value })} />
      <label htmlFor={`${k}-limit`}>At most</label>
      <span className="env-limit">
        <input id={`${k}-limit`} type="number" min={1} max={MAX_LIMIT} value={env.limit} onChange={(e) => put({ limit: Math.max(1, Math.min(MAX_LIMIT, Number(e.target.value) || 1)) })} /> at once
      </span>
      <label htmlFor={`${k}-folder`}>Made in</label>
      <input id={`${k}-folder`} value={env.folder} placeholder={source?.path ? `${source.path}-worktrees` : 'beside the checkout'} onChange={(e) => put({ folder: e.target.value.trim() })} />
      <label htmlFor={`${k}-sparse`}>Only these folders</label>
      <textarea id={`${k}-sparse`} rows={4} value={d.sparseText} placeholder="One per line. Empty for the whole repo." onChange={(e) => set({ sparseText: e.target.value })} />
      <label htmlFor={`${k}-presets`}>Folder presets</label>
      <textarea id={`${k}-presets`} rows={3} value={d.presetsText} placeholder="Backend: Backend, SharedDlls, Tools" onChange={(e) => set({ presetsText: e.target.value })} />
    </div>
  );
}

/** A project's environments in a line or two, with the button that edits them. */
export function EnvironmentsSummary({ project, envs, onEdit, onOpen }: { project: Item; envs: Environment[] | null; onEdit: () => void; onOpen?: (id: string) => void }) {
  return (
    <div className="setup-row setup-envs">
      <span className="muted small">Environments</span>
      {envs === null ? (
        <span className="muted small">Looking…</span>
      ) : envs.length === 0 ? (
        <span className="muted small">None yet, so {project.title}’s threads chat but no agent can start.</span>
      ) : (
        <ul>
          {hardEnvs(envs).map((h) => {
            const f = factories(envs).find((x) => x.from === h.id);
            return (
              <li key={h.id}>
                <button type="button" className="link-btn inline env-name" title={`Open ${h.name}`} onClick={() => onOpen?.(h.id)}>
                  {h.name}
                </button>{' '}
                <span className="muted small">
                  {h.type === 'unity' ? 'Unity checkout' : 'web app'}
                  {f ? ', and' : ''}
                </span>
                {f && (
                  <>
                    {' '}
                    <button type="button" className="link-btn inline small" title={`Open ${f.name}`} onClick={() => onOpen?.(f.id)}>
                      up to {f.limit} worktrees of it
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className="link-btn inline" onClick={onEdit}>
        {envs && envs.length > 0 ? 'Edit them' : 'Add one'}
      </button>
    </div>
  );
}
