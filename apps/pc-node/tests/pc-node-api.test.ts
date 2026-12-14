import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHUNK_SIZE_BYTES,
  sha256Hex,
  signHelloAuth,
  splitToChunks,
  type WireControlMessage,
} from '@inkdrop/protocol';
import { PcNodeStore } from '../src/config/store.js';
import { NoteStorageEngine } from '../src/storage/noteStorage.js';
import { PeerSessionHandler } from '../src/p2p/peerManager.js';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  isLoopbackHost,
  createPcNodeServer,
  type PcNodeServerInstance,
} from '../src/server/app.js';

function makeValidJpeg(sizeBytes: number): Uint8Array {
  const bytes = new Uint8Array(sizeBytes);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < sizeBytes - 2; i++) {
    bytes[i] = (i * 29 + 7) & 0xff;
  }
  bytes[sizeBytes - 2] = 0xff;
  bytes[sizeBytes - 1] = 0xd9;
  return bytes;
}

describe('SDD-001 AC-02, AC-03 & AC-04: PC Node Loopback Server, Pairing, Streams CRUD & P2P Session', () => {
  let tmpRoot: string;
  let dataDir: string;
  let streamRoot: string;
  let server: PcNodeServerInstance | null = null;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-pcnode-api-'));
    dataDir = path.join(tmpRoot, 'appdata');
    streamRoot = path.join(tmpRoot, 'SecretProject', '.inkdrop');
    fs.mkdirSync(streamRoot, { recursive: true });
  });

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('A-01: enforces loopback-only binding (127.0.0.1:8787 default) and refuses 0.0.0.0', async () => {
    expect(DEFAULT_HOST).toBe('127.0.0.1');
    expect(DEFAULT_PORT).toBe(8787);
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);

    expect(() =>
      createPcNodeServer({
        host: '0.0.0.0',
        port: 0,
        dataDir,
      }),
    ).toThrow(/loopback|127\.0\.0\.1/i);

    server = createPcNodeServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
    });
    const addr = await server.start();
    expect(addr.host).toBe('127.0.0.1');

    const healthRes = await fetch(`${addr.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const body = (await healthRes.json()) as { ok: boolean; deviceId: string; csrfToken: string };
    expect(body.ok).toBe(true);
    expect(body.deviceId).toMatch(/^INK-/);
    expect(body.csrfToken.length).toBeGreaterThan(10);
  });

  it('A-02: manages QR pairing lifecycle, authenticates HELLO_AUTH, and blocks device immediately after 1-click Revoke', async () => {
    server = createPcNodeServer({ host: '127.0.0.1', port: 0, dataDir });
    const addr = await server.start();

    const health = (await (await fetch(`${addr.url}/api/health`)).json()) as {
      deviceId: string;
      csrfToken: string;
    };

    const pairingRes = await fetch(`${addr.url}/api/pairing`);
    expect(pairingRes.status).toBe(200);
    const pairingData = (await pairingRes.json()) as {
      payload: {
        v: number;
        pcDeviceId: string;
        pairingCode: string;
        pairingSecret: string;
        expiresAt: string;
      };
      qrSvg: string;
    };
    expect(pairingData.payload.v).toBe(1);
    expect(pairingData.payload.pairingCode).toMatch(/^\d{4}-\d{4}$/);
    expect(pairingData.qrSvg).toContain('<svg');
    expect(JSON.stringify(pairingData).toLowerCase()).not.toContain('apikey');

    const completeRes = await fetch(`${addr.url}/api/pairing/complete`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': health.csrfToken,
      },
      body: JSON.stringify({
        pairingCode: pairingData.payload.pairingCode,
        pairingSecret: pairingData.payload.pairingSecret,
        mobileDeviceId: 'MOB-PIXEL-01',
        mobileName: 'Sir Pixel 9',
      }),
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as { deviceToken: string };
    expect(completed.deviceToken.length).toBeGreaterThanOrEqual(32);

    // GET /api/devices MUST NOT leak deviceToken
    const devicesList = (await (await fetch(`${addr.url}/api/devices`)).json()) as {
      devices: Array<Record<string, unknown>>;
    };
    expect(devicesList.devices.length).toBe(1);
    expect(devicesList.devices[0]?.mobileDeviceId).toBe('MOB-PIXEL-01');
    expect(devicesList.devices[0]?.deviceToken).toBeUndefined();

    // Authenticate via PeerSessionHandler
    const peer1 = new PeerSessionHandler(server.store, server.storage);
    const nowMs = Date.now();
    const hello: WireControlMessage = {
      type: 'HELLO_AUTH',
      mobileDeviceId: 'MOB-PIXEL-01',
      mobileName: 'Sir Pixel 9',
      pcDeviceId: health.deviceId,
      timestamp: nowMs,
      nonce: 'n-01',
      hmacSignature: await signHelloAuth({
        deviceToken: completed.deviceToken,
        mobileDeviceId: 'MOB-PIXEL-01',
        pcDeviceId: health.deviceId,
        timestamp: nowMs,
        nonce: 'n-01',
      }),
    };
    const authReplies = await peer1.handleControlMessage(hello, nowMs);
    expect(authReplies[0]?.type).toBe('AUTH_OK');
    expect(authReplies[1]?.type).toBe('FOLDER_STREAMS_SYNC');

    // Revoke device via 1-click API
    const revokeRes = await fetch(`${addr.url}/api/devices/MOB-PIXEL-01/revoke`, {
      method: 'POST',
      headers: { 'x-inkdrop-csrf': health.csrfToken },
    });
    expect(revokeRes.status).toBe(200);

    // Subsequent HELLO_AUTH must be rejected with AUTH_REVOKED
    const peer2 = new PeerSessionHandler(server.store, server.storage);
    const revokedReplies = await peer2.handleControlMessage(hello, nowMs + 1000);
    expect(revokedReplies[0]?.type).toBe('AUTH_REVOKED');
  });

  it('A-03 & A-04: supports persistent Folder Streams CRUD and strips absolute filesystem paths from FOLDER_STREAMS_SYNC', async () => {
    server = createPcNodeServer({ host: '127.0.0.1', port: 0, dataDir });
    const addr = await server.start();

    const health = (await (await fetch(`${addr.url}/api/health`)).json()) as {
      deviceId: string;
      csrfToken: string;
    };

    const createRes = await fetch(`${addr.url}/api/streams`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': health.csrfToken,
      },
      body: JSON.stringify({
        id: 'secret-proj',
        name: 'Secret Project',
        targetPath: streamRoot,
        agentWorkspacePath: path.dirname(streamRoot),
        icon: 'folder-code',
        color: '#0ea5e9',
        ocrMode: 'off',
        agentTriggerEnabled: false,
      }),
    });
    expect(createRes.status).toBe(201);

    // Update stream
    const updateRes = await fetch(`${addr.url}/api/streams/secret-proj`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': health.csrfToken,
      },
      body: JSON.stringify({
        name: 'Secret Project Renamed',
        ocrMode: 'gemini',
      }),
    });
    expect(updateRes.status).toBe(200);

    // Verify persistence across fresh PcNodeStore instance
    const reloadedStore = new PcNodeStore(dataDir);
    const reloadedStream = reloadedStore.getStream('secret-proj');
    expect(reloadedStream?.name).toBe('Secret Project Renamed');
    expect(reloadedStream?.ocrMode).toBe('gemini');

    // Verify FOLDER_STREAMS_SYNC strips targetPath and agentWorkspacePath
    const publicStreams = reloadedStore.listPublicStreams();
    expect(publicStreams.length).toBe(1);
    const syncJson = JSON.stringify({ type: 'FOLDER_STREAMS_SYNC', streams: publicStreams });
    expect(syncJson).toContain('Secret Project Renamed');
    expect(syncJson).not.toContain('SecretProject');
    expect(syncJson).not.toContain('targetPath');
    expect(syncJson).not.toContain('agentWorkspacePath');

    // Delete stream
    const delRes = await fetch(`${addr.url}/api/streams/secret-proj`, {
      method: 'DELETE',
      headers: { 'x-inkdrop-csrf': health.csrfToken },
    });
    expect(delRes.status).toBe(200);
    expect(new PcNodeStore(dataDir).listStreams().length).toBe(0);
  });

  it('A-05: transfers a multi-chunk JPEG over PeerSessionHandler and saves atomically + deduplicates retries', async () => {
    const store = new PcNodeStore(dataDir);
    const storage = new NoteStorageEngine(store);
    const identity = store.getIdentity();

    store.createStream({
      id: 'uiporge',
      name: 'UIPorge',
      targetPath: streamRoot,
      ocrMode: 'off',
      agentTriggerEnabled: false,
    });

    const pairing = store.createPairingSession('ws://127.0.0.1:8788');
    const { deviceToken } = store.completePairing({
      pairingCode: pairing.pairingCode,
      pairingSecret: pairing.pairingSecret,
      mobileDeviceId: 'MOB-E2E-01',
      mobileName: 'Sir Android',
    });

    const peer = new PeerSessionHandler(store, storage);
    const nowMs = Date.now();
    const authRes = await peer.handleControlMessage(
      {
        type: 'HELLO_AUTH',
        mobileDeviceId: 'MOB-E2E-01',
        mobileName: 'Sir Android',
        pcDeviceId: identity.deviceId,
        timestamp: nowMs,
        nonce: 'e2e-nonce-1',
        hmacSignature: await signHelloAuth({
          deviceToken,
          mobileDeviceId: 'MOB-E2E-01',
          pcDeviceId: identity.deviceId,
          timestamp: nowMs,
          nonce: 'e2e-nonce-1',
        }),
      },
      nowMs,
    );
    expect(authRes[0]?.type).toBe('AUTH_OK');
    expect(authRes[1]?.type).toBe('FOLDER_STREAMS_SYNC');
    expect(JSON.stringify(authRes[1])).not.toContain('SecretProject');

    const jpeg = makeValidJpeg(CHUNK_SIZE_BYTES * 2 + 4096);
    const fileSha = await sha256Hex(jpeg);
    const chunks = splitToChunks('page-1', jpeg, CHUNK_SIZE_BYTES);

    const beginReplies = await peer.handleControlMessage({
      type: 'NOTE_BEGIN',
      noteId: '01JFZ8E2E0001',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T23:50:00+07:00',
      tags: ['p2p', 'coffee-shop'],
      caption: 'Sent from coffee shop',
      files: [
        {
          fileId: 'page-1',
          mimeType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          sha256: fileSha,
          totalChunks: chunks.length,
        },
      ],
    });
    expect(beginReplies.length).toBe(0);

    for (const chunk of chunks) {
      peer.handleBinaryChunk(chunk);
    }

    const commitReplies = await peer.handleControlMessage({
      type: 'NOTE_COMMIT',
      noteId: '01JFZ8E2E0001',
    });
    expect(commitReplies.length).toBe(1);
    expect(commitReplies[0]).toMatchObject({
      type: 'NOTE_ACK',
      noteId: '01JFZ8E2E0001',
      status: 'SAVED',
      savedDateFolder: '2026-12-13',
    });

    const dateDir = path.join(streamRoot, '2026-12-13');
    const savedJpgs = fs.readdirSync(dateDir).filter((f) => f.endsWith('.jpg'));
    expect(savedJpgs.length).toBe(1);
    expect(Buffer.compare(fs.readFileSync(path.join(dateDir, savedJpgs[0]!)), Buffer.from(jpeg))).toBe(0);

    // Retry same noteId -> DUPLICATE_IGNORED
    await peer.handleControlMessage({
      type: 'NOTE_BEGIN',
      noteId: '01JFZ8E2E0001',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T23:50:00+07:00',
      tags: ['p2p'],
      files: [
        {
          fileId: 'page-1',
          mimeType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          sha256: fileSha,
          totalChunks: chunks.length,
        },
      ],
    });
    for (const chunk of chunks) {
      peer.handleBinaryChunk(chunk);
    }
    const retryReplies = await peer.handleControlMessage({
      type: 'NOTE_COMMIT',
      noteId: '01JFZ8E2E0001',
    });
    expect(retryReplies[0]).toMatchObject({
      type: 'NOTE_ACK',
      noteId: '01JFZ8E2E0001',
      status: 'DUPLICATE_IGNORED',
    });
  });
});
