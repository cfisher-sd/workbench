import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCode } from '../src/codeCheck.ts';
import { run } from '../src/exec.ts';
import { appDir } from '../src/paths.ts';

describe('checking the server code loads before a restart', () => {
  it('passes this checkout', async () => {
    expect(await checkCode(appDir(), run)).toBeNull();
  });

  it('says where and why code doesn’t load', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-code-'));
    try {
      await mkdir(path.join(root, 'server', 'src'), { recursive: true });
      await writeFile(path.join(root, 'server', 'src', 'index.ts'), "import './app.ts';\n");
      await writeFile(path.join(root, 'server', 'src', 'app.ts'), "import './mcp.ts';\nexport const ok = 1;\n");
      await writeFile(path.join(root, 'server', 'src', 'mcp.ts'), 'enum X { A }\n');
      const why = await checkCode(root, run);
      expect(why).toMatch(/^server\/src\/mcp\.ts:1: SyntaxError .*enum/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
