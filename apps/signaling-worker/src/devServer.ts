import http from 'node:http';
import { WebSocketServer } from 'ws';
import { SignalingRoomHub, MAX_SIGNALING_FRAME_BYTES } from './hub.js';

export interface LocalSignalingServer {
  start(): Promise<{ url: string; host: string; port: number }>;
  stop(): Promise<void>;
}

export function createLocalSignalingServer(options?: {
  host?: string;
  port?: number;
}): LocalSignalingServer {
  const host = options?.host ?? '127.0.0.1';
  const port = options?.port ?? 8788;
  const hub = new SignalingRoomHub();

  const httpServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'inkdrop-signaling-worker', storage: 'none' }));
      return;
    }
    res.writeHead(426, { 'content-type': 'text/plain' });
    res.end('Upgrade Required: WebSocket signaling only');
  });

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: MAX_SIGNALING_FRAME_BYTES,
  });

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      hub.handleMessage(ws, data.toString('utf8'));
    });
    ws.on('close', () => hub.detach(ws));
    ws.on('error', () => hub.detach(ws));
  });

  return {
    start() {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          const addr = httpServer.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({ url: `ws://${host}:${boundPort}`, host, port: boundPort });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        wss.close(() => {
          httpServer.close(() => resolve());
        });
      });
    },
  };
}

// Run standalone when invoked directly (`npm run dev:signal`)
const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('devServer.ts') || process.argv[1].endsWith('devServer.js'));

if (isDirectRun) {
  const port = Number(process.env['SIGNALING_PORT'] ?? 8788);
  const host = process.env['SIGNALING_HOST'] ?? '127.0.0.1';
  const srv = createLocalSignalingServer({ host, port });
  srv.start().then((info) => {
    console.log(`[InkDrop Signaling] Listening on ${info.url} (Stateless, 0 storage)`);
  });
}
