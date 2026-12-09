import type { Runner } from './exec.ts';

/** Secrets never touch JSON files or logs; the real store is the macOS Keychain. */
export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

export const KEYCHAIN_SERVICE = 'workbench';

function assertName(name: string): void {
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new Error(`Invalid secret name: ${name}`);
  }
}

/**
 * Keychain-backed store using the built-in `security` tool. Values are written through `security -i`
 * on stdin as hex, so they never appear in a process argument list and need no quoting.
 */
export class KeychainSecrets implements SecretStore {
  private readonly runner: Runner;

  constructor(runner: Runner) {
    this.runner = runner;
  }

  async get(name: string): Promise<string | null> {
    assertName(name);
    const r = await this.runner('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', name, '-w']);
    return r.code === 0 ? r.stdout.replace(/\n$/, '') : null;
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    const hex = Buffer.from(value, 'utf8').toString('hex');
    const r = await this.runner('security', ['-i'], {
      input: `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -l "Workbench ${name}" -X ${hex}\n`,
    });
    if (r.code !== 0 || /error/i.test(r.stderr)) {
      throw new Error(`Keychain write failed for ${name}: ${r.stderr.trim() || `exit ${r.code}`}`);
    }
  }

  async delete(name: string): Promise<void> {
    assertName(name);
    await this.runner('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', name]);
  }
}

/** In-memory store for tests. */
export class MemorySecrets implements SecretStore {
  readonly values = new Map<string, string>();

  async get(name: string): Promise<string | null> {
    assertName(name);
    return this.values.get(name) ?? null;
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    this.values.set(name, value);
  }

  async delete(name: string): Promise<void> {
    assertName(name);
    this.values.delete(name);
  }
}

/** Writes, reads back and deletes a throwaway secret, so Settings can show the Keychain works. */
export async function checkSecrets(store: SecretStore): Promise<{ ok: boolean; error?: string }> {
  const name = 'probe';
  const value = `probe-${Date.now()}`;
  try {
    await store.set(name, value);
    const back = await store.get(name);
    await store.delete(name);
    return back === value ? { ok: true } : { ok: false, error: 'The Keychain returned a different value than was written.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
