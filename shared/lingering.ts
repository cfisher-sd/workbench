// Lingering changes: what's left uncommitted in a checkout (cube, cube2) once the work there is done.
// Unity rewrites some assets as it runs (TextMeshPro fills font atlases, code sets a material's render
// queue), and those edits land in the real files. Each file gets a group saying how sure Workbench is
// that it's junk; you choose what goes, and what goes is saved as a patch first.

export type LingerKind = 'noise' | 'unsure' | 'work';

export interface LingeringFile {
  path: string;
  /** M modified, D deleted (tracked files only: new files are left alone). */
  status: 'M' | 'D';
  kind: LingerKind;
  /** Why it's in its group, in words. */
  why: string;
  added: number;
  removed: number;
}

export interface Lingering {
  envId: string;
  branch: string | null;
  files: LingeringFile[];
  /** The agent working there and whether it's done; null when none is. Prompted only when none is, or it's done. */
  holder: { sessionId: string; itemId: string | null; label: string; done: string | null } | null;
  /** What was thrown away before, newest first, to bring back. */
  discarded: DiscardedPatch[];
}

export interface DiscardedPatch {
  name: string;
  at: string;
  branch: string | null;
  files: string[];
}

/** Code and data: never Unity's own churn, whatever else is true of it. */
const CODE = /\.(cs|csproj|sln|props|targets|json|ya?ml|xml|txt|md|sh|py|ts|js|sql|proto|config|asmdef|asmref|shader|hlsl|cginc|compute|uss|uxml)$/i;
/** Asset types Unity rewrites on its own. */
const UNITY = /\.(asset|mat|prefab|unity|meta|controller|anim|overrideController|physicMaterial|lighting|spriteatlas|spriteatlasv2|playable|signal|mixer|renderTexture|cubemap|flare|guiskin|fontsettings|brush|mask|terrainlayer)$/i;

/** One-line kinds of churn, by what changed in the file (its changed lines, without the +/-). */
const RENDER_QUEUE = /^\s*m_CustomRenderQueue:\s*-?\d+\s*$/;

/**
 * Which group a lingering file is in. `touched`: the agent's branch changed it in its commits, so a
 * change left over may be unfinished work. `changed`: its changed lines (for the kinds told apart by
 * what changed; may be empty).
 */
export function lingerKind(file: string, o: { touched: boolean; unityProject: string; changed?: readonly string[] }): { kind: LingerKind; why: string } {
  const name = file.split('/').pop() ?? file;
  if (o.touched) return { kind: 'work', why: 'its branch changed this file, so this may be work left over' };
  if (CODE.test(name)) return { kind: 'work', why: 'code or data, never Unity’s own churn' };
  const inUnity = o.unityProject !== '' && (file === o.unityProject || file.startsWith(`${o.unityProject}/`));
  if (!inUnity || !UNITY.test(name)) return { kind: 'unsure', why: 'not a kind of file Unity rewrites by itself' };
  if (/ SDF\b[^/]*\.asset$/i.test(name)) return { kind: 'noise', why: 'a TextMeshPro font asset, which Unity adds glyphs to as text shows' };
  if (/\.mat$/i.test(name) && o.changed && o.changed.length > 0 && o.changed.every((l) => RENDER_QUEUE.test(l))) {
    return { kind: 'noise', why: 'only its render queue changed, which code sets as it runs' };
  }
  return { kind: 'unsure', why: 'a Unity asset its branch didn’t change, often Unity’s churn but worth a look' };
}

/** Thrown away by default: only what's surely Unity's churn. */
export function tickedByDefault(f: Pick<LingeringFile, 'kind'>): boolean {
  return f.kind === 'noise';
}
