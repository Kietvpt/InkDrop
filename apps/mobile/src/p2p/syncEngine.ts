import {
  CHUNK_SIZE_BYTES,
  encodeBinaryChunkFrame,
  randomBase64Url,
  signHelloAuth,
  splitToChunks,
  type FolderStreamPublic,
  type IPeerTransport,
  type NoteAckStatus,
  type WireControlMessage,
} from '@inkdrop/protocol';
import type { OfflineNoteQueue } from '../queue/offlineQueue.js';
import {
  loadCachedStreamsJson,
  saveCachedStreamsJson,
  type PairedPcConfig,
} from './pairingManager.js';

export type MobileConnectionState =
  | 'unpaired'
  | 'offline'
  | 'connecting'
  | 'online'
  | 'revoked';

export interface SyncProgress {
  noteId: string;
  sentChunks: number;
  totalChunks: number;
}

interface AckWaiter {
  resolve: (ack: {
    status: NoteAckStatus;
    savedDateFolder?: string;
    reason?: string;
  }) => void;
  reject: (err: Error) => void;
}

export class MobileSyncEngine {
  private connectionState: MobileConnectionState = 'offline';
  private revokedReason: string | null = null;
  private transport: IPeerTransport | null = null;
  private unsubControl: (() => void) | null = null;
  private cachedStreams: FolderStreamPublic[] = loadCachedStreamsJson<FolderStreamPublic>();
  private readonly stateListeners = new Set<() => void>();
  private readonly ackWaiters = new Map<string, AckWaiter>();
  private authPromise: Promise<void> | null = null;
  private resolveAuth: (() => void) | null = null;
  private drainPromise: Promise<void> | null = null;
  private drainRequestedAgain = false;
  private pendingStatusUpdates = Promise.resolve();
  private currentProgress: SyncProgress | null = null;

  private activeConfig: PairedPcConfig | null = null;
  private onPairingUpgraded?: (updated: PairedPcConfig) => void;

  constructor(private readonly queue: OfflineNoteQueue) {}

  setOnPairingUpgraded(handler: (updated: PairedPcConfig) => void): void {
    this.onPairingUpgraded = handler;
  }

  getConnectionState(): MobileConnectionState {
    return this.connectionState;
  }

  getRevokedReason(): string | null {
    return this.revokedReason;
  }

  getCachedStreams(): FolderStreamPublic[] {
    return this.cachedStreams.map((s) => ({ ...s }));
  }

  setCachedStreams(streams: FolderStreamPublic[]): void {
    this.cachedStreams = streams.map((s) => ({
      id: s.id,
      name: s.name,
      icon: s.icon,
      color: s.color,
      ocrMode: s.ocrMode,
      agentTriggerEnabled: s.agentTriggerEnabled,
    }));
    saveCachedStreamsJson(this.cachedStreams);
    this.notify();
  }

  getSyncProgress(): SyncProgress | null {
    return this.currentProgress ? { ...this.currentProgress } : null;
  }

  subscribe(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  async connect(transport: IPeerTransport, config: PairedPcConfig): Promise<void> {
    this.disconnect();

    this.transport = transport;
    this.activeConfig = config;
    this.revokedReason = null;
    this.connectionState = 'connecting';
    this.notify();

    this.authPromise = new Promise<void>((resolve) => {
      this.resolveAuth = resolve;
    });

    this.unsubControl = transport.onControl((msg) => {
      this.handleControlMessage(msg);
    });

    // If this config still holds a one-time pairingCode from QR/manual entry,
    // complete in-band DTLS pairing first to exchange for a permanent deviceToken.
    if (config.pendingPairingCode) {
      transport.sendControl({
        type: 'PAIR_REQUEST',
        pairingCode: config.pendingPairingCode,
        pairingSecret: config.deviceToken,
        mobileDeviceId: config.mobileDeviceId,
        mobileName: config.mobileName,
      });
      await this.authPromise;
      return;
    }

    const timestamp = Date.now();
    const nonce = randomBase64Url(16);
    const hmacSignature = await signHelloAuth({
      deviceToken: config.deviceToken,
      mobileDeviceId: config.mobileDeviceId,
      pcDeviceId: config.pcDeviceId,
      timestamp,
      nonce,
    });

    transport.sendControl({
      type: 'HELLO_AUTH',
      mobileDeviceId: config.mobileDeviceId,
      mobileName: config.mobileName,
      pcDeviceId: config.pcDeviceId,
      timestamp,
      nonce,
      hmacSignature,
    });

    await this.authPromise;
  }

  disconnect(): void {
    this.unsubControl?.();
    this.unsubControl = null;
    if (this.transport) {
      this.transport.close();
      this.transport = null;
    }
    for (const [, waiter] of this.ackWaiters) {
      waiter.reject(new Error('Transport disconnected before NOTE_ACK'));
    }
    this.ackWaiters.clear();
    this.currentProgress = null;
    if (this.connectionState !== 'revoked') {
      this.connectionState = 'offline';
    }
    this.resolveAuth?.();
    this.resolveAuth = null;
    this.notify();
  }

  private handleControlMessage(msg: WireControlMessage): void {
    if (msg.type === 'PAIR_OK') {
      if (this.activeConfig) {
        const upgraded: PairedPcConfig = {
          pcDeviceId: msg.pcDeviceId,
          pcName: msg.pcName,
          signalingUrl: this.activeConfig.signalingUrl,
          mobileDeviceId: msg.mobileDeviceId,
          mobileName: this.activeConfig.mobileName,
          deviceToken: msg.deviceToken,
          pairedAt: new Date().toISOString(),
          revoked: false,
        };
        this.activeConfig = upgraded;
        this.onPairingUpgraded?.(upgraded);
      }
      this.connectionState = 'online';
      this.resolveAuth?.();
      this.resolveAuth = null;
      this.notify();
      void this.drainQueue();
      return;
    }

    if (msg.type === 'PAIR_REJECTED') {
      this.connectionState = 'revoked';
      this.revokedReason = msg.reason;
      this.unsubControl?.();
      this.unsubControl = null;
      if (this.transport) {
        this.transport.close();
        this.transport = null;
      }
      this.resolveAuth?.();
      this.resolveAuth = null;
      this.notify();
      return;
    }

    if (msg.type === 'AUTH_OK') {
      this.connectionState = 'online';
      this.resolveAuth?.();
      this.resolveAuth = null;
      this.notify();
      void this.drainQueue();
      return;
    }

    if (msg.type === 'AUTH_REVOKED') {
      this.connectionState = 'revoked';
      this.revokedReason = msg.reason;
      this.unsubControl?.();
      this.unsubControl = null;
      if (this.transport) {
        this.transport.close();
        this.transport = null;
      }
      for (const [, waiter] of this.ackWaiters) {
        waiter.reject(new Error(`AUTH_REVOKED: ${msg.reason}`));
      }
      this.ackWaiters.clear();
      this.currentProgress = null;
      this.resolveAuth?.();
      this.resolveAuth = null;
      this.notify();
      return;
    }

    if (msg.type === 'FOLDER_STREAMS_SYNC') {
      // Strip strictly to FolderStreamPublic fields (SEC-05)
      this.setCachedStreams(msg.streams);
      return;
    }

    if (msg.type === 'NOTE_ACK') {
      const waiter = this.ackWaiters.get(msg.noteId);
      if (waiter) {
        this.ackWaiters.delete(msg.noteId);
        waiter.resolve({
          status: msg.status,
          ...(msg.savedDateFolder ? { savedDateFolder: msg.savedDateFolder } : {}),
          ...(msg.reason ? { reason: msg.reason } : {}),
        });
      }
      return;
    }

    if (msg.type === 'NOTE_STATUS_UPDATE') {
      this.pendingStatusUpdates = this.pendingStatusUpdates
        .then(async () => {
          await this.queue.updatePipelineStatus(msg.noteId, msg.status, msg.detail);
          this.notify();
        })
        .catch(() => {});
    }
  }

  drainQueue(): Promise<void> {
    if (this.connectionState !== 'online' || !this.transport) {
      return Promise.resolve();
    }
    if (this.drainPromise) {
      this.drainRequestedAgain = true;
      return this.drainPromise;
    }

    this.drainPromise = this.runDrainLoop().finally(() => {
      this.drainPromise = null;
      this.currentProgress = null;
      this.notify();
      if (this.drainRequestedAgain && this.connectionState === 'online') {
        this.drainRequestedAgain = false;
        void this.drainQueue();
      }
    });

    return this.drainPromise;
  }

  private async runDrainLoop(): Promise<void> {
    const pending = await this.queue.listPendingFifo();

    for (const note of pending) {
      if (this.connectionState !== 'online' || !this.transport) {
        break;
      }

      const transport = this.transport;
      await this.queue.markStatus(note.noteId, 'SENDING');
      this.notify();

      const fileChunksList = note.files.map((file) => ({
        file,
        chunks: splitToChunks(file.fileId, file.bytes, CHUNK_SIZE_BYTES),
      }));

      const totalChunks = fileChunksList.reduce((acc, item) => acc + item.chunks.length, 0);
      let sentChunks = 0;
      this.currentProgress = { noteId: note.noteId, sentChunks: 0, totalChunks };
      this.notify();

      const ackPromise = new Promise<{
        status: NoteAckStatus;
        savedDateFolder?: string;
        reason?: string;
      }>((resolve, reject) => {
        this.ackWaiters.set(note.noteId, { resolve, reject });
      });

      try {
        transport.sendControl({
          type: 'NOTE_BEGIN',
          noteId: note.noteId,
          streamId: note.streamId,
          capturedAt: note.capturedAt,
          tags: note.tags,
          ...(note.caption ? { caption: note.caption } : {}),
          files: fileChunksList.map(({ file, chunks }) => ({
            fileId: file.fileId,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            sha256: file.sha256,
            totalChunks: chunks.length,
          })),
        });

        for (const { chunks } of fileChunksList) {
          for (const chunk of chunks) {
            if (this.connectionState !== 'online' || !this.transport) {
              throw new Error('Disconnected mid-transfer');
            }
            transport.sendBinary(encodeBinaryChunkFrame(chunk));
            sentChunks += 1;
            this.currentProgress = { noteId: note.noteId, sentChunks, totalChunks };
          }
        }

        transport.sendControl({
          type: 'NOTE_COMMIT',
          noteId: note.noteId,
        });

        const ack = await ackPromise;
        if (ack.status === 'SAVED' || ack.status === 'DUPLICATE_IGNORED') {
          await this.queue.markStatus(note.noteId, 'SYNCED', {
            ...(ack.savedDateFolder ? { savedDateFolder: ack.savedDateFolder } : {}),
          });
        } else {
          await this.queue.markStatus(note.noteId, 'FAILED_REJECTED', {
            errorReason: ack.reason ?? 'Rejected by PC Node',
          });
        }
        this.notify();
      } catch {
        this.ackWaiters.delete(note.noteId);
        // Revert to PENDING if connection dropped so it retries automatically on reconnect
        await this.queue.markStatus(note.noteId, 'PENDING');
        this.notify();
        break;
      }
    }
  }

  async reassignAndRetry(noteId: string, newStreamId: string): Promise<void> {
    await this.queue.reassignStream(noteId, newStreamId);
    this.notify();
    if (this.connectionState === 'online') {
      await this.drainQueue();
    }
  }

  async waitForIdle(): Promise<void> {
    if (this.authPromise) {
      await this.authPromise;
    }
    // Allow microtasks from AUTH_OK -> drainQueue() to schedule
    await Promise.resolve();
    while (this.drainPromise) {
      await this.drainPromise;
      await Promise.resolve();
    }
    await this.pendingStatusUpdates;
  }
}
