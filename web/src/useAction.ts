import { useState } from 'react';

/** Reports how a call went to an error line: cleared when it works, its message when it doesn't. */
export function reportTo(onError: (m: string | null) => void) {
  return (p: Promise<unknown>): Promise<void> => p.then(
    () => onError(null),
    (e: Error) => onError(e.message),
  );
}

/**
 * One thing at a time: `run` marks it busy while `fn` runs, keeps its error (and passes it to `report`,
 * if given), and returns its result, or undefined if it failed.
 */
export function useAction(report?: (m: string | null) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    try {
      const result = await fn();
      setError(null);
      report?.(null);
      return result;
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      report?.(message);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
