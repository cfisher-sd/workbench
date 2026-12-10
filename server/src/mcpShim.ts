// The Workbench connector as Claude Code starts it: a stdio MCP server that hands each JSON-RPC message
// to Workbench (POST /api/mcp/:session, with the session's token) and writes back the answer. It holds no
// logic of its own: see mcp.ts. Claude Code runs it from the session's mcp.json, with these variables.

import http from 'node:http';
import readline from 'node:readline';

const port = Number(process.env.WORKBENCH_PORT);
const session = process.env.WORKBENCH_SESSION ?? '';
const token = process.env.WORKBENCH_TOKEN ?? '';

function post(body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: `/api/mcp/${encodeURIComponent(session)}`,
        headers: {
          Host: `localhost:${port}`,
          Origin: `http://localhost:${port}`,
          'Content-Type': 'application/json',
          'X-Workbench-Token': token,
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 120_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Workbench took too long to answer.')));
    req.on('error', reject);
    req.end(body);
  });
}

// One message at a time, in order.
let queue = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  queue = queue.then(async () => {
    let id: unknown = null;
    try {
      id = (JSON.parse(line) as { id?: unknown }).id ?? null;
    } catch {
      // Workbench answers the parse error.
    }
    try {
      const r = await post(line);
      if (r.status === 200 && r.text) process.stdout.write(`${r.text}\n`);
      else if (r.status !== 204 && id !== null) {
        const message = r.status === 403 ? 'Workbench refused: this session’s token is stale. Resume the session from Workbench.' : `Workbench answered ${r.status}: ${r.text.slice(0, 200)}`;
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message } })}\n`);
      }
    } catch (err) {
      if (id !== null) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `Workbench isn’t reachable: ${(err as Error).message}` } })}\n`);
    }
  });
});
rl.on('close', () => void queue.then(() => process.exit(0)));
