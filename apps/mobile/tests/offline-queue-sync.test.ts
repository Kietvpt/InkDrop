import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decodeBinaryChunkFrame,
  type IPeerTransport,
  type WireControlMessage,
} from '@inkdrop/protocol';
import {
  NoteStorageEngine,
  PcNodeStore,
  PeerSessionHandler,
} from '@inkdrop/pc-node';
import { prepareCapturedNote } from '../src/capture/imageValidator.js';
import {
  InMemoryQueueStorage,
  OfflineNoteQueue,
} from '../src/queue/offlineQueue.js';
import { MobileSyncEngine } from '../src/p2p/syncEngine.js';
import type { PairedPcConfig } from '../src/p2p/pairingManager.js';

function makeValidJpeg(size = 40_000, seed = 7): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) {
    bytes[i] = (i * 17 + seed) & 0xff;
  }
  return bytes;
}

/**
 * In-memory loopback IPeerTransport connecting MobileSyncEngine directly to
 * the real PC Node PeerSessionHandler for deterministic E2E testing.
 */
class LoopbackPcTransport implements IPeerTransport {
  private readonly controlHandlers = new Set<(msg: WireControlMessage) => void>();
  private readonly binaryHandlers = new Set<(frame: Uint8Array) => void>();
  public closed = false;
  public sentControlCount = 0;

  constructor(private readonly pcHandler: PeerSessionHandler) {}

  sendControl(message: WireControlMessage): void {
    if (this.closed) return;
    this.sentControlCount += 1;
    void this.pcHandler.handleControlMessage(message).then((responses) => {
      if (this.closed) return;
      for (const res of responses) {
        this.emitControlFromPc(res);
      }
    });
  }

  sendBinary(frame: Uint8Array): void {
    if (this.closed) return;
    const decoded = decodeBinaryChunkFrame(frame);
    this.pcHandler.handleBinaryChunk(decoded);
  }

  emitControlFromPc(message: WireControlMessage): void {
    for (const handler of this.controlHandlers) {
      handler(message);
    }
  }

  onControl(handler: (message: WireControlMessage) => void): () => void {
    this.controlHandlers.add(handler);
    return () => this.controlHandlers.delete(handler);
  }

  onBinary(handler: (frame: Uint8Array) => void): () => void {
    this.binaryHandlers.add(handler);
    return () => this.binaryHandlers.delete(handler);
  }

  close(): void {
    this.closed = true;
  }
}

describe('SDD-002: Offline FIFO Queue & E2E Sync with Real PC Node (AC-02, AC-04, AC-05, AC-06, SEC-04)', () => {
  let tempRoot: string;
  let dataDir: string;
  let streamDir: string;
  let store: PcNodeStore;
  let storage: NoteStorageEngine;
  let streamId: string;
  let pairedConfig: PairedPcConfig;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-sdd002-'));
    dataDir = path.join(tempRoot, 'pc-data');
    streamDir = path.join(tempRoot, 'projects', 'uiporge-notes');
    fs.mkdirSync(streamDir, { recursive: true });

    store = new PcNodeStore(dataDir);
    storage = new NoteStorageEngine(store);

    const stream = store.createStream({
      name: 'UIPorge',
      targetPath: streamDir,
      icon: 'folder',
      color: '#10b981',
      ocrMode: 'off',
      agentTriggerEnabled: false,
    });
    streamId = stream.id;

    const pairing = store.createPairingSession('ws://127.0.0.1:8788');
    const pairedResult = store.completePairing({
      pairingCode: pairing.pairingCode,
      pairingSecret: pairing.pairingSecret,
      mobileDeviceId: 'INK-MOB1-2222-3333',
      mobileName: 'Sir Android',
    });

    pairedConfig = {
      pcDeviceId: store.getIdentity().deviceId,
      pcName: store.getIdentity().deviceName,
      signalingUrl: 'ws://127.0.0.1:8788',
      mobileDeviceId: pairedResult.device.mobileDeviceId,
      mobileName: pairedResult.device.mobileName,
      deviceToken: pairedResult.deviceToken,
      pairedAt: pairedResult.device.pairedAt,
      revoked: false,
    };
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('queues 3 notes offline in FIFO order, then auto-drains on connect & writes atomic date folders on PC', async () => {
    const queue = new OfflineNoteQueue(new InMemoryQueueStorage());
    const engine = new MobileSyncEngine(queue);

    // PC is OFFLINE: capture 3 notes across dates
    const note1 = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-13T23:40:00+07:00',
      tags: ['#idea'],
      caption: 'Late night cafe sketch',
      files: [{ bytes: makeValidJpeg(40_000, 1), mimeType: 'image/jpeg' }],
    });
    const note2 = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-14T08:15:00+07:00',
      tags: ['#bug'],
      files: [{ bytes: makeValidJpeg(25_000, 2), mimeType: 'image/jpeg' }],
    });
    const note3 = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-14T09:00:00+07:00',
      tags: ['#urgent'],
      files: [{ bytes: makeValidJpeg(18_000, 3), mimeType: 'image/jpeg' }],
    });

    await queue.enqueue(note1);
    await queue.enqueue(note2);
    await queue.enqueue(note3);

    expect((await queue.listPendingFifo()).map((n) => n.noteId)).toEqual([
      note1.noteId,
      note2.noteId,
      note3.noteId,
    ]);

    // PC comes ONLINE
    const savedOrder: string[] = [];
    const pcHandler = new PeerSessionHandler(store, storage, {
      onNoteSaved: (id) => savedOrder.push(id),
    });
    const transport = new LoopbackPcTransport(pcHandler);

    await engine.connect(transport, pairedConfig);
    await engine.waitForIdle();

    expect(engine.getConnectionState()).toBe('online');
    // Cached folder streams received and stripped of local targetPath (SEC-05)
    const cachedStreams = engine.getCachedStreams();
    expect(cachedStreams).toHaveLength(1);
    expect(cachedStreams[0]?.id).toBe(streamId);
    expect('targetPath' in (cachedStreams[0] as unknown as Record<string, unknown>)).toBe(false);

    // Drained in strict FIFO order
    expect(savedOrder).toEqual([note1.noteId, note2.noteId, note3.noteId]);

    const allNotes = await queue.listAll();
    expect(allNotes.every((n) => n.status === 'SYNCED')).toBe(true);
    expect(allNotes.find((n) => n.noteId === note1.noteId)?.savedDateFolder).toBe('2026-12-13');

    // Verify physical PC folder has 2026-12-13 and 2026-12-14 folders
    expect(fs.existsSync(path.join(streamDir, '2026-12-13'))).toBe(true);
    expect(fs.existsSync(path.join(streamDir, '2026-12-14'))).toBe(true);
  });

  it('handles idempotent retry (DUPLICATE_IGNORED) without creating duplicate files on PC', async () => {
    const queue = new OfflineNoteQueue(new InMemoryQueueStorage());
    const engine = new MobileSyncEngine(queue);

    const note = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-14T10:00:00+07:00',
      files: [{ bytes: makeValidJpeg(20_000, 9), mimeType: 'image/jpeg' }],
    });
    await queue.enqueue(note);

    const pcHandler = new PeerSessionHandler(store, storage);
    const transport = new LoopbackPcTransport(pcHandler);
    await engine.connect(transport, pairedConfig);
    await engine.waitForIdle();

    const dateDir = path.join(streamDir, '2026-12-14');
    const filesAfterFirst = fs.readdirSync(dateDir);

    // Simulate mobile lost ACK and retries exact same noteId
    await queue.markPending(note.noteId);
    await engine.drainQueue();
    await engine.waitForIdle();

    const updated = await queue.get(note.noteId);
    expect(updated?.status).toBe('SYNCED');
    expect(fs.readdirSync(dateDir)).toEqual(filesAfterFirst);
  });

  it('marks REJECTED note as FAILED_REJECTED without blocking later notes, and allows reassign + retry', async () => {
    const queue = new OfflineNoteQueue(new InMemoryQueueStorage());
    const engine = new MobileSyncEngine(queue);

    const badNote = await prepareCapturedNote({
      streamId: 'deleted-stream-id',
      capturedAt: '2026-12-14T11:00:00+07:00',
      files: [{ bytes: makeValidJpeg(10_000, 4), mimeType: 'image/jpeg' }],
    });
    const goodNote = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-14T11:05:00+07:00',
      files: [{ bytes: makeValidJpeg(10_000, 5), mimeType: 'image/jpeg' }],
    });

    await queue.enqueue(badNote);
    await queue.enqueue(goodNote);

    const pcHandler = new PeerSessionHandler(store, storage);
    const transport = new LoopbackPcTransport(pcHandler);
    await engine.connect(transport, pairedConfig);
    await engine.waitForIdle();

    const badAfter = await queue.get(badNote.noteId);
    const goodAfter = await queue.get(goodNote.noteId);
    expect(badAfter?.status).toBe('FAILED_REJECTED');
    expect(badAfter?.errorReason).toBeTruthy();
    expect(goodAfter?.status).toBe('SYNCED');

    // Reassign deleted streamId to valid streamId and retry
    await engine.reassignAndRetry(badNote.noteId, streamId);
    await engine.waitForIdle();

    const badRecovered = await queue.get(badNote.noteId);
    expect(badRecovered?.status).toBe('SYNCED');
  });

  it('SEC-04: stops syncing and marks revoked immediately when PC returns AUTH_REVOKED', async () => {
    store.revokeDevice(pairedConfig.mobileDeviceId);

    const queue = new OfflineNoteQueue(new InMemoryQueueStorage());
    const engine = new MobileSyncEngine(queue);
    const note = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-14T12:00:00+07:00',
      files: [{ bytes: makeValidJpeg(8_000, 6), mimeType: 'image/jpeg' }],
    });
    await queue.enqueue(note);

    const pcHandler = new PeerSessionHandler(store, storage);
    const transport = new LoopbackPcTransport(pcHandler);

    await engine.connect(transport, pairedConfig);
    await engine.waitForIdle();

    expect(engine.getConnectionState()).toBe('revoked');
    expect(transport.closed).toBe(true);
    expect((await queue.get(note.noteId))?.status).toBe('PENDING');
  });

  it('updates note pipelineStatus when PC pushes NOTE_STATUS_UPDATE', async () => {
    const queue = new OfflineNoteQueue(new InMemoryQueueStorage());
    const engine = new MobileSyncEngine(queue);
    const note = await prepareCapturedNote({
      streamId,
      capturedAt: '2026-12-14T13:00:00+07:00',
      files: [{ bytes: makeValidJpeg(8_000, 8), mimeType: 'image/jpeg' }],
    });
    await queue.enqueue(note);

    const pcHandler = new PeerSessionHandler(store, storage);
    const transport = new LoopbackPcTransport(pcHandler);

    await engine.connect(transport, pairedConfig);
    await engine.waitForIdle();

    transport.emitControlFromPc({
      type: 'NOTE_STATUS_UPDATE',
      noteId: note.noteId,
      status: 'PLAN_READY',
      detail: 'plan.md created',
    });

    await engine.waitForIdle();
    const updated = await queue.get(note.noteId);
    expect(updated?.pipelineStatus).toBe('PLAN_READY');
  });
});
