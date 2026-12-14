import { SignalingRoomHub } from './hub.js';

interface CfWebSocket {
  accept(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(event: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(event: 'close' | 'error', listener: () => void): void;
}

interface CfWebSocketPair {
  0: CfWebSocket;
  1: CfWebSocket;
}

declare const WebSocketPair: new () => CfWebSocketPair;

/**
 * Cloudflare Workers Free Durable Object (Stateless, 0 KV/R2/D1 storage).
 * Relays ~1 KB SDP/ICE handshakes only; never receives images or API keys.
 */
export class InkDropSignalingRoom {
  private readonly hub = new SignalingRoomHub();

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(
        JSON.stringify({ ok: true, service: 'inkdrop-signaling-worker', storage: 'none' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    server.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : '';
      this.hub.handleMessage(server, text);
    });
    server.addEventListener('close', () => this.hub.detach(server));
    server.addEventListener('error', () => this.hub.detach(server));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit);
  }
}

export default {
  async fetch(
    request: Request,
    env: { SIGNALING_ROOMS?: { idFromName(name: string): unknown; get(id: unknown): { fetch(req: Request): Promise<Response> } } },
  ): Promise<Response> {
    const url = new URL(request.url);
    const room = url.searchParams.get('room') || 'default';
    if (!env.SIGNALING_ROOMS) {
      return new Response('Missing SIGNALING_ROOMS Durable Object binding', { status: 500 });
    }
    const stub = env.SIGNALING_ROOMS.get(env.SIGNALING_ROOMS.idFromName(room));
    return stub.fetch(request);
  },
};
