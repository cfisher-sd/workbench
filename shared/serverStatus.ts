// The running server's status, for the sidebar: how long it's been up, the commit it started on, and
// whether its code changed after it started (then it should be restarted to run what's on disk).

export interface ServerStatus {
  startedAt: string;
  /** The checkout's commit when the server started, short; null if it isn't a git checkout. */
  commit: string | null;
  /** The checkout's commit now. */
  commitNow: string | null;
  /** The newest server code changed after it started, or null: it runs what's on disk. */
  stale: { file: string; at: string } | null;
  /** When it's stale and the code on disk doesn't load (so a restart would fail), why; else null. */
  broken: string | null;
}

/**
 * Why server code didn't load, from what Node printed: where (relative to the checkout) and the error,
 * like "server/src/mcp.ts:369: SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript enum is not
 * supported in strip-only mode".
 */
export function loadError(stderr: string, root: string): string {
  const lines = stderr.split('\n').map((l) => l.trim());
  // Where: a line that's just a path and line number, as a file:// link or a plain path.
  const at = lines.find((l) => /^(file:\/\/)?\/\S.*:\d+$/.test(l));
  const where = at ? decodeURIComponent(at.replace(/^file:\/\//, '')).replace(`${root.replace(/\/$/, '')}/`, '') : null;
  const error = lines.find((l) => /^[A-Za-z]*Error\b/.test(l)) ?? lines.filter(Boolean).at(-1) ?? 'It exited with an error.';
  return (where ? `${where}: ${error}` : error).slice(0, 400);
}

/** Whether a file is code the server runs: .ts under server/src or shared, not tests. */
export function isServerCode(rel: string): boolean {
  const p = rel.split('\\').join('/');
  return (p.startsWith('server/src/') || p.startsWith('shared/')) && p.endsWith('.ts') && !p.includes('/test/');
}

/** The newest server code file changed after `startedMs`, or null. */
export function staleSince(files: readonly { path: string; mtimeMs: number }[], startedMs: number): { file: string; at: string } | null {
  let newest: { path: string; mtimeMs: number } | null = null;
  for (const f of files) if (isServerCode(f.path) && f.mtimeMs > startedMs && (!newest || f.mtimeMs > newest.mtimeMs)) newest = f;
  return newest ? { file: newest.path, at: new Date(newest.mtimeMs).toISOString() } : null;
}

/** A short span, like "45s", "12m", "3h 5m" or "2d 4h". */
export function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** What the status says when you point at it. */
export function statusTitle(s: ServerStatus, now: number): string {
  const up = `Server up ${span(now - Date.parse(s.startedAt))}${s.commit ? `, started on ${s.commit}` : ''}.`;
  if (!s.stale) return `${up} It runs the code on disk.`;
  if (s.broken) return `${up} Its code changed, but doesn’t load, so a restart would fail: ${s.broken}`;
  const moved = s.commitNow && s.commitNow !== s.commit ? ` The checkout is on ${s.commitNow} now.` : '';
  return `${up} Restart it to run its new code: ${s.stale.file} changed ${span(now - Date.parse(s.stale.at))} ago.${moved}`;
}
