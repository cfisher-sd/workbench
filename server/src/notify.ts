import type { Runner } from './exec.ts';

/** Escapes a value for an AppleScript double-quoted string. */
export function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
}

export interface Notice {
  title: string;
  subtitle?: string;
  body: string;
}

export function notificationScript(n: Notice): string {
  let script = `display notification ${appleScriptString(n.body)} with title ${appleScriptString(n.title)}`;
  if (n.subtitle) script += ` subtitle ${appleScriptString(n.subtitle)}`;
  return script;
}

export type Notifier = (n: Notice) => Promise<void>;

/** A silent macOS notification (macOS lists it under Script Editor). The alert sound plays separately. */
export function osascriptNotifier(runner: Runner): Notifier {
  return async (n) => {
    await runner('osascript', ['-e', notificationScript(n)], { timeoutMs: 10_000 });
  };
}
