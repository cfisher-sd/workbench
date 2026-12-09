import type { FastifyInstance } from 'fastify';

// Agents run Claude with shell access in the user's repos, so a page on another site must never
// be able to drive this server. Two guards:
//  1. Host allowlist: defeats DNS rebinding (evil.com resolving to 127.0.0.1 sends Host: evil.com).
//  2. Origin check on every state-changing request and WebSocket upgrade: defeats CSRF (and
//     cross-site WebSocket hijacking) from any other origin.
// No CORS headers are ever sent, so other origins cannot read responses either.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function allowedHosts(port: number): string[] {
  return [`localhost:${port}`, `127.0.0.1:${port}`];
}

export function hostAllowed(host: string | undefined, port: number): boolean {
  return host !== undefined && allowedHosts(port).includes(host.toLowerCase());
}

export function originAllowed(origin: string | undefined, port: number): boolean {
  return origin !== undefined && allowedHosts(port).some((h) => origin.toLowerCase() === `http://${h}`);
}

export function registerGuards(app: FastifyInstance, port: number): void {
  // Only JSON bodies: a cross-site form can send text/plain without a preflight.
  app.removeContentTypeParser('text/plain');
  app.addHook('onRequest', async (req, reply) => {
    if (!hostAllowed(req.headers.host, port)) {
      return reply.code(421).send({ error: 'Host not allowed' });
    }
    // A WebSocket upgrade is a GET, but it opens a terminal: it needs our own Origin too.
    const upgrading = typeof req.headers.upgrade === 'string' && req.headers.upgrade.toLowerCase() === 'websocket';
    if (!SAFE_METHODS.has(req.method) || upgrading) {
      const origin = req.headers.origin;
      if (!originAllowed(typeof origin === 'string' ? origin : undefined, port)) {
        return reply.code(403).send({ error: 'Cross-origin request refused' });
      }
    }
    if (req.method === 'OPTIONS') {
      // Preflights get no CORS headers, so the browser blocks the real request.
      return reply.code(204).send();
    }
  });
}
