import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocketServer, type WebSocket } from 'ws';
import type { OcrMode } from '@inkdrop/protocol';
import { PcNodeStore, type AgentTriggerMode } from '../config/store.js';
import { NoteStorageEngine } from '../storage/noteStorage.js';
import { OcrProviderRouter } from '../ocr/ocrRouter.js';
import {
  defaultNativeFolderPicker,
  type NativeFolderPicker,
} from './folderPicker.js';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;
export const DEFAULT_SIGNALING_URL = 'ws://127.0.0.1:8788';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

export interface PcNodeServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  signalingUrl?: string;
  webGuiDir?: string;
  allowNonLoopback?: boolean;
  folderPicker?: NativeFolderPicker;
}

export interface PcNodeServerInstance {
  readonly store: PcNodeStore;
  readonly storage: NoteStorageEngine;
  readonly csrfToken: string;
  start(): Promise<{ url: string; host: string; port: number }>;
  stop(): Promise<void>;
  broadcastEvent(event: string, payload: unknown): void;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const MAX_API_BODY_BYTES = 1024 * 1024; // 1 MB for JSON management API

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > MAX_API_BODY_BYTES) {
      throw new Error('Request body exceeds 1 MB limit');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Expected JSON object body');
  }
  return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

function defaultWebGuiDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../web-gui/dist');
}

export function createPcNodeServer(options: PcNodeServerOptions = {}): PcNodeServerInstance {
  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const signalingUrl = options.signalingUrl ?? DEFAULT_SIGNALING_URL;
  const webGuiDir = path.resolve(options.webGuiDir ?? defaultWebGuiDir());

  // Red Line #1: Strictly enforce loopback binding by default
  if (!isLoopbackHost(host) && !options.allowNonLoopback) {
    throw new Error(
      `Security Red Line #1 violation: PC Node Web GUI must bind strictly to loopback (127.0.0.1), refused host "${host}"`,
    );
  }

  const store = new PcNodeStore(options.dataDir);
  const storage = new NoteStorageEngine(store);
  const ocrRouter = new OcrProviderRouter(store);
  const folderPicker = options.folderPicker ?? defaultNativeFolderPicker;
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const guiClients = new Set<WebSocket>();

  function broadcastEvent(event: string, payload: unknown): void {
    const msg = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
    for (const ws of guiClients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(msg);
      }
    }
  }

  function requireCsrf(req: IncomingMessage, res: ServerResponse): boolean {
    const provided = req.headers['x-inkdrop-csrf'];
    if (typeof provided !== 'string' || provided !== csrfToken) {
      sendJson(res, 403, { error: 'Invalid or missing x-inkdrop-csrf token' });
      return false;
    }
    return true;
  }

  async function buildPairingResponse(forceRefresh: boolean) {
    const payload = forceRefresh
      ? store.createPairingSession(signalingUrl)
      : store.getActivePairingSession(signalingUrl)!;
    const qrSvg = await QRCode.toString(JSON.stringify(payload), {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });
    return { payload, qrSvg };
  }

  function serveStaticGui(urlPathname: string, res: ServerResponse): void {
    if (!fs.existsSync(webGuiDir)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><body><h1>InkDrop PC Node Running</h1><p>Web GUI bundle not built yet. Run <code>npm run build:gui</code>.</p></body></html>',
      );
      return;
    }

    const sanitizedRel = urlPathname === '/' ? 'index.html' : urlPathname.replace(/^\/+/, '');
    const candidate = path.resolve(webGuiDir, sanitizedRel);
    const rootWithSep = webGuiDir.endsWith(path.sep) ? webGuiDir : webGuiDir + path.sep;

    const isInside =
      process.platform === 'win32'
        ? candidate.toLowerCase().startsWith(rootWithSep.toLowerCase())
        : candidate.startsWith(rootWithSep);

    let filePath = isInside && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      ? candidate
      : path.join(webGuiDir, 'index.html');

    if (!fs.existsSync(filePath)) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, {
      'content-type': contentType,
      'x-content-type-options': 'nosniff',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  const httpServer = http.createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const parsedUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = parsedUrl.pathname;

      // Health & session bootstrap
      if (method === 'GET' && pathname === '/api/health') {
        const identity = store.getIdentity();
        sendJson(res, 200, {
          ok: true,
          deviceId: identity.deviceId,
          pcName: identity.deviceName,
          host,
          port,
          csrfToken,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/status') {
        const identity = store.getIdentity();
        const pairing = await buildPairingResponse(false);
        sendJson(res, 200, {
          identity,
          host,
          port,
          signalingUrl,
          csrfToken,
          activePairing: pairing,
          streams: store.listStreams(),
          devices: store.listDevices(),
          recentNotes: store.listRecentNotes(30),
          settings: store.getPublicSettings(),
        });
        return;
      }

      // PC-Only OCR & Agent Settings (Red Line #4: NEVER expose plaintext API keys)
      if (method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, { settings: store.getPublicSettings() });
        return;
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        if (!requireCsrf(req, res)) return;
        const body = await readJsonBody(req);
        const updated = store.updateSettings({
          ...(typeof body['geminiApiKey'] === 'string'
            ? { geminiApiKey: body['geminiApiKey'] }
            : {}),
          ...(typeof body['clearGeminiApiKey'] === 'boolean'
            ? { clearGeminiApiKey: body['clearGeminiApiKey'] }
            : {}),
          ...(typeof body['geminiModel'] === 'string'
            ? { geminiModel: body['geminiModel'] }
            : {}),
          ...(typeof body['ollamaBaseUrl'] === 'string'
            ? { ollamaBaseUrl: body['ollamaBaseUrl'] }
            : {}),
          ...(typeof body['ollamaModel'] === 'string'
            ? { ollamaModel: body['ollamaModel'] }
            : {}),
          ...(typeof body['agentTriggerMode'] === 'string'
            ? { agentTriggerMode: body['agentTriggerMode'] as AgentTriggerMode }
            : {}),
          ...(typeof body['agentCliCommand'] === 'string'
            ? { agentCliCommand: body['agentCliCommand'] }
            : {}),
          ...(typeof body['windowsToastEnabled'] === 'boolean'
            ? { windowsToastEnabled: body['windowsToastEnabled'] }
            : {}),
        });
        broadcastEvent('settings_updated', updated);
        sendJson(res, 200, { settings: updated });
        return;
      }

      if (method === 'POST' && pathname === '/api/ocr/check') {
        if (!requireCsrf(req, res)) return;
        const status = await ocrRouter.checkProviders();
        sendJson(res, 200, status);
        return;
      }

      // Native OS Folder Picker (Loopback + CSRF protected)
      if (method === 'POST' && pathname === '/api/fs/pick-folder') {
        if (!requireCsrf(req, res)) return;
        const body = await readJsonBody(req);
        const picked = await folderPicker({
          ...(typeof body['title'] === 'string' ? { title: body['title'] } : {}),
          ...(typeof body['initialPath'] === 'string'
            ? { initialPath: body['initialPath'] }
            : {}),
        });
        sendJson(res, 200, picked);
        return;
      }

      // Pairing endpoints
      if (method === 'GET' && pathname === '/api/pairing') {
        const data = await buildPairingResponse(false);
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/pairing/refresh') {
        if (!requireCsrf(req, res)) return;
        const data = await buildPairingResponse(true);
        broadcastEvent('pairing_updated', data);
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/pairing/complete') {
        if (!requireCsrf(req, res)) return;
        const body = await readJsonBody(req);
        const result = store.completePairing({
          pairingCode: String(body['pairingCode'] ?? ''),
          ...(typeof body['pairingSecret'] === 'string'
            ? { pairingSecret: body['pairingSecret'] }
            : {}),
          mobileDeviceId: String(body['mobileDeviceId'] ?? ''),
          mobileName: String(body['mobileName'] ?? 'Mobile Device'),
        });
        broadcastEvent('devices_updated', store.listDevices());
        sendJson(res, 200, result);
        return;
      }

      // Paired devices endpoints
      if (method === 'GET' && pathname === '/api/devices') {
        sendJson(res, 200, { devices: store.listDevices() });
        return;
      }

      const revokeMatch = /^\/api\/devices\/([^/]+)\/revoke$/.exec(pathname);
      if (method === 'POST' && revokeMatch) {
        if (!requireCsrf(req, res)) return;
        const deviceId = decodeURIComponent(revokeMatch[1]!);
        const revoked = store.revokeDevice(deviceId);
        if (!revoked) {
          sendJson(res, 404, { error: 'Device not found' });
          return;
        }
        broadcastEvent('devices_updated', store.listDevices());
        sendJson(res, 200, { ok: true, mobileDeviceId: deviceId });
        return;
      }

      // Folder Streams CRUD
      if (method === 'GET' && pathname === '/api/streams') {
        sendJson(res, 200, { streams: store.listStreams() });
        return;
      }

      if (method === 'POST' && pathname === '/api/streams') {
        if (!requireCsrf(req, res)) return;
        const body = await readJsonBody(req);
        const created = store.createStream({
          ...(typeof body['id'] === 'string' ? { id: body['id'] } : {}),
          name: String(body['name'] ?? ''),
          targetPath: String(body['targetPath'] ?? ''),
          ...(typeof body['icon'] === 'string' ? { icon: body['icon'] } : {}),
          ...(typeof body['color'] === 'string' ? { color: body['color'] } : {}),
          ...(typeof body['ocrMode'] === 'string' ? { ocrMode: body['ocrMode'] as OcrMode } : {}),
          ...(typeof body['agentTriggerEnabled'] === 'boolean'
            ? { agentTriggerEnabled: body['agentTriggerEnabled'] }
            : {}),
          ...(typeof body['agentWorkspacePath'] === 'string'
            ? { agentWorkspacePath: body['agentWorkspacePath'] }
            : {}),
        });
        broadcastEvent('streams_updated', store.listStreams());
        sendJson(res, 201, { stream: created });
        return;
      }

      const streamIdMatch = /^\/api\/streams\/([^/]+)$/.exec(pathname);
      if (streamIdMatch && method === 'PUT') {
        if (!requireCsrf(req, res)) return;
        const id = decodeURIComponent(streamIdMatch[1]!);
        const body = await readJsonBody(req);
        const updated = store.updateStream(id, {
          ...(typeof body['name'] === 'string' ? { name: body['name'] } : {}),
          ...(typeof body['targetPath'] === 'string' ? { targetPath: body['targetPath'] } : {}),
          ...(typeof body['icon'] === 'string' ? { icon: body['icon'] } : {}),
          ...(typeof body['color'] === 'string' ? { color: body['color'] } : {}),
          ...(typeof body['ocrMode'] === 'string' ? { ocrMode: body['ocrMode'] as OcrMode } : {}),
          ...(typeof body['agentTriggerEnabled'] === 'boolean'
            ? { agentTriggerEnabled: body['agentTriggerEnabled'] }
            : {}),
          ...(typeof body['agentWorkspacePath'] === 'string'
            ? { agentWorkspacePath: body['agentWorkspacePath'] }
            : {}),
        });
        broadcastEvent('streams_updated', store.listStreams());
        sendJson(res, 200, { stream: updated });
        return;
      }

      if (streamIdMatch && method === 'DELETE') {
        if (!requireCsrf(req, res)) return;
        const id = decodeURIComponent(streamIdMatch[1]!);
        const deleted = store.deleteStream(id);
        if (!deleted) {
          sendJson(res, 404, { error: 'Stream not found' });
          return;
        }
        broadcastEvent('streams_updated', store.listStreams());
        sendJson(res, 200, { ok: true, id });
        return;
      }

      // Recent notes feed
      if (method === 'GET' && pathname === '/api/notes/recent') {
        sendJson(res, 200, { notes: store.listRecentNotes(50) });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
        return;
      }

      // Serve Syncthing-style Web GUI static assets
      serveStaticGui(pathname, res);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      sendJson(res, 400, { error: message });
    }
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  wss.on('connection', (ws) => {
    guiClients.add(ws);
    ws.on('close', () => guiClients.delete(ws));
    ws.on('error', () => guiClients.delete(ws));
  });

  return {
    store,
    storage,
    csrfToken,
    broadcastEvent,
    start() {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          const addr = httpServer.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({ url: `http://${host}:${boundPort}`, host, port: boundPort });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        for (const ws of guiClients) {
          ws.close();
        }
        guiClients.clear();
        wss.close(() => {
          httpServer.close(() => resolve());
        });
      });
    },
  };
}
