import type { ServerResponse } from 'node:http';
import type { LiveEvent } from '../../shared/api.ts';

/** Server-sent events to every open page. */
export class EventHub {
  private readonly clients = new Set<ServerResponse>();

  add(res: ServerResponse): void {
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
  }

  publish(event: LiveEvent): void {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) {
      res.write(line);
    }
  }

  get size(): number {
    return this.clients.size;
  }

  closeAll(): void {
    for (const res of this.clients) {
      res.end();
    }
    this.clients.clear();
  }
}
