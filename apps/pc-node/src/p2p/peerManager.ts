import {
  ChunkAssembler,
  MAX_FILES_PER_NOTE,
  type BinaryChunkFrame,
  type IAgentTrigger,
  type IOcrProvider,
  type NoteFileMeta,
  type WireControlMessage,
  verifyHelloAuth,
} from '@inkdrop/protocol';
import { PcNodeStore } from '../config/store.js';
import { NoteStorageEngine } from '../storage/noteStorage.js';
import { NoopOcrProvider } from '../ocr/noopOcrProvider.js';
import { OcrProviderRouter } from '../ocr/ocrRouter.js';
import { AevumInboxAgentTrigger } from '../agent/aevumInboxTrigger.js';

interface ActiveNoteTransfer {
  noteId: string;
  streamId: string;
  capturedAt: string;
  tags: string[];
  caption?: string;
  filesMeta: NoteFileMeta[];
  assemblers: Map<string, ChunkAssembler>;
}

export interface PeerSessionHooks {
  onNoteSaved?: (noteId: string, streamId: string) => void;
  onDevicePaired?: (mobileDeviceId: string) => void;
  onStatusUpdate?: (
    noteId: string,
    status: 'OCR_DONE' | 'AGENT_TRIGGERED' | 'PLAN_READY',
    detail?: string,
  ) => void;
  ocrProvider?: IOcrProvider;
  ocrRouter?: OcrProviderRouter;
  agentTrigger?: IAgentTrigger;
}

export class PeerSessionHandler {
  private authenticatedDeviceId: string | null = null;
  private authenticatedDeviceName: string | null = null;
  private readonly usedNonces = new Set<string>();
  private readonly activeTransfers = new Map<string, ActiveNoteTransfer>();
  private readonly fileIdToNoteId = new Map<string, string>();
  private readonly ocrProvider: IOcrProvider | undefined;
  private readonly ocrRouter: OcrProviderRouter;
  private readonly customAgentTrigger: IAgentTrigger | undefined;

  constructor(
    private readonly store: PcNodeStore,
    private readonly storage: NoteStorageEngine,
    private readonly hooks: PeerSessionHooks = {},
  ) {
    this.ocrProvider = hooks.ocrProvider;
    this.ocrRouter = hooks.ocrRouter ?? new OcrProviderRouter(store);
    this.customAgentTrigger = hooks.agentTrigger;
  }

  isAuthenticated(): boolean {
    return this.authenticatedDeviceId !== null;
  }

  getAuthenticatedDeviceId(): string | null {
    return this.authenticatedDeviceId;
  }

  async handleControlMessage(
    msg: WireControlMessage,
    nowMs: number = Date.now(),
  ): Promise<WireControlMessage[]> {
    if (msg.type === 'PAIR_REQUEST') {
      return this.handlePairRequest(msg, nowMs);
    }

    if (msg.type === 'HELLO_AUTH') {
      return this.handleHelloAuth(msg, nowMs);
    }

    if (!this.authenticatedDeviceId) {
      return [{ type: 'AUTH_REVOKED', reason: 'Peer is not authenticated' }];
    }

    // Re-check revocation on every control message so 1-click revoke takes effect immediately
    const deviceRecord = this.store.getDeviceRecord(this.authenticatedDeviceId);
    if (!deviceRecord || deviceRecord.revokedAt) {
      this.authenticatedDeviceId = null;
      return [{ type: 'AUTH_REVOKED', reason: 'Device access has been revoked' }];
    }

    if (msg.type === 'NOTE_BEGIN') {
      return this.handleNoteBegin(msg);
    }

    if (msg.type === 'NOTE_COMMIT') {
      return this.handleNoteCommit(msg.noteId);
    }

    return [];
  }

  handleBinaryChunk(frame: BinaryChunkFrame): void {
    if (!this.authenticatedDeviceId) {
      throw new Error('Cannot accept binary chunk from unauthenticated peer');
    }
    const noteId = this.fileIdToNoteId.get(frame.fileId);
    if (!noteId) {
      throw new Error(`Unexpected binary chunk for unknown fileId: ${frame.fileId}`);
    }
    const transfer = this.activeTransfers.get(noteId);
    const assembler = transfer?.assemblers.get(frame.fileId);
    if (!assembler) {
      throw new Error(`No active ChunkAssembler for fileId: ${frame.fileId}`);
    }
    assembler.addChunk(frame);
  }

  buildFolderStreamsSync(): WireControlMessage {
    return {
      type: 'FOLDER_STREAMS_SYNC',
      streams: this.store.listPublicStreams(),
    };
  }

  private handlePairRequest(
    msg: Extract<WireControlMessage, { type: 'PAIR_REQUEST' }>,
    nowMs: number,
  ): WireControlMessage[] {
    try {
      const identity = this.store.getIdentity();
      const result = this.store.completePairing({
        pairingCode: msg.pairingCode,
        pairingSecret: msg.pairingSecret,
        mobileDeviceId: msg.mobileDeviceId,
        mobileName: msg.mobileName,
        nowMs,
      });

      this.authenticatedDeviceId = result.device.mobileDeviceId;
      this.authenticatedDeviceName = result.device.mobileName;
      this.hooks.onDevicePaired?.(result.device.mobileDeviceId);

      return [
        {
          type: 'PAIR_OK',
          pcDeviceId: identity.deviceId,
          pcName: identity.deviceName,
          mobileDeviceId: result.device.mobileDeviceId,
          deviceToken: result.deviceToken,
        },
        this.buildFolderStreamsSync(),
      ];
    } catch (err) {
      return [
        {
          type: 'PAIR_REJECTED',
          reason: err instanceof Error ? err.message : 'Pairing rejected',
        },
      ];
    }
  }

  private async handleHelloAuth(
    msg: Extract<WireControlMessage, { type: 'HELLO_AUTH' }>,
    nowMs: number,
  ): Promise<WireControlMessage[]> {
    const identity = this.store.getIdentity();
    if (msg.pcDeviceId !== identity.deviceId) {
      return [{ type: 'AUTH_REVOKED', reason: 'Target pcDeviceId mismatch' }];
    }

    const device = this.store.getDeviceRecord(msg.mobileDeviceId);
    if (!device) {
      return [{ type: 'AUTH_REVOKED', reason: 'Unknown mobile device (not paired)' }];
    }
    if (device.revokedAt) {
      return [{ type: 'AUTH_REVOKED', reason: 'Device has been revoked' }];
    }

    const nonceKey = `${msg.mobileDeviceId}:${msg.nonce}`;
    if (this.usedNonces.has(nonceKey)) {
      return [{ type: 'AUTH_REVOKED', reason: 'Replay nonce detected' }];
    }

    const check = await verifyHelloAuth({
      deviceToken: device.deviceToken,
      mobileDeviceId: msg.mobileDeviceId,
      pcDeviceId: msg.pcDeviceId,
      timestamp: msg.timestamp,
      nonce: msg.nonce,
      hmacSignature: msg.hmacSignature,
      nowMs,
    });

    if (!check.valid) {
      return [{ type: 'AUTH_REVOKED', reason: check.reason ?? 'HMAC verification failed' }];
    }

    this.usedNonces.add(nonceKey);
    if (this.usedNonces.size > 1000) {
      this.usedNonces.clear();
    }

    this.authenticatedDeviceId = device.mobileDeviceId;
    this.authenticatedDeviceName = device.mobileName || msg.mobileName;
    this.store.touchDeviceLastSeen(device.mobileDeviceId, new Date(nowMs).toISOString());

    return [
      {
        type: 'AUTH_OK',
        pcDeviceId: identity.deviceId,
        pcName: identity.deviceName,
        mobileDeviceId: device.mobileDeviceId,
      },
      this.buildFolderStreamsSync(),
    ];
  }

  private handleNoteBegin(
    msg: Extract<WireControlMessage, { type: 'NOTE_BEGIN' }>,
  ): WireControlMessage[] {
    if (msg.files.length === 0 || msg.files.length > MAX_FILES_PER_NOTE) {
      return [
        {
          type: 'NOTE_ACK',
          noteId: msg.noteId,
          status: 'REJECTED',
          reason: `Invalid file count: ${msg.files.length}`,
        },
      ];
    }

    const assemblers = new Map<string, ChunkAssembler>();
    try {
      for (const fileMeta of msg.files) {
        const assembler = new ChunkAssembler({
          fileId: fileMeta.fileId,
          expectedSizeBytes: fileMeta.sizeBytes,
          expectedSha256: fileMeta.sha256,
          totalChunks: fileMeta.totalChunks,
        });
        assemblers.set(fileMeta.fileId, assembler);
      }
    } catch (err) {
      return [
        {
          type: 'NOTE_ACK',
          noteId: msg.noteId,
          status: 'REJECTED',
          reason: err instanceof Error ? err.message : 'Invalid file metadata',
        },
      ];
    }

    this.cleanupTransfer(msg.noteId);
    this.activeTransfers.set(msg.noteId, {
      noteId: msg.noteId,
      streamId: msg.streamId,
      capturedAt: msg.capturedAt,
      tags: msg.tags,
      ...(msg.caption ? { caption: msg.caption } : {}),
      filesMeta: msg.files,
      assemblers,
    });

    for (const fileMeta of msg.files) {
      this.fileIdToNoteId.set(fileMeta.fileId, msg.noteId);
    }

    return [];
  }

  private async handleNoteCommit(noteId: string): Promise<WireControlMessage[]> {
    const transfer = this.activeTransfers.get(noteId);
    if (!transfer) {
      return [
        {
          type: 'NOTE_ACK',
          noteId,
          status: 'REJECTED',
          reason: 'No active NOTE_BEGIN transfer found for noteId',
        },
      ];
    }

    try {
      const assembledFiles: Array<{ fileId: string; mimeType: string; bytes: Uint8Array }> = [];
      for (const fileMeta of transfer.filesMeta) {
        const assembler = transfer.assemblers.get(fileMeta.fileId);
        if (!assembler) {
          throw new Error(`Missing assembler for ${fileMeta.fileId}`);
        }
        const bytes = await assembler.finalize();
        assembledFiles.push({
          fileId: fileMeta.fileId,
          mimeType: fileMeta.mimeType,
          bytes,
        });
      }

      const saveResult = await this.storage.saveNote({
        noteId: transfer.noteId,
        streamId: transfer.streamId,
        capturedAt: transfer.capturedAt,
        sourceDevice: this.authenticatedDeviceName ?? this.authenticatedDeviceId ?? 'Mobile',
        tags: transfer.tags,
        ...(transfer.caption ? { caption: transfer.caption } : {}),
        files: assembledFiles,
      });

      const outgoing: WireControlMessage[] = [
        {
          type: 'NOTE_ACK',
          noteId: transfer.noteId,
          status: saveResult.status,
          ...(saveResult.savedDateFolder
            ? { savedDateFolder: saveResult.savedDateFolder }
            : {}),
          ...(saveResult.reason ? { reason: saveResult.reason } : {}),
        },
      ];

      // Red Line #8: Run OCR & Agent Trigger ONLY on freshly SAVED notes (NEVER on DUPLICATE_IGNORED)
      if (saveResult.status === 'SAVED') {
        const stream = this.store.getStream(transfer.streamId);
        const settings = this.store.getSettings();

        if (stream && saveResult.savedImagePaths && saveResult.savedMarkdownPath) {
          // 1. Optional OCR Adapter with graceful fallback (AC-04)
          if (stream.ocrMode !== 'off') {
            try {
              const provider =
                this.ocrProvider ??
                this.ocrRouter.resolveProvider(stream.ocrMode) ??
                new NoopOcrProvider();
              if (await provider.isAvailable()) {
                const ocrResult = await provider.extractMarkdown({
                  noteId: transfer.noteId,
                  imagePaths: saveResult.savedImagePaths,
                  languageHint: 'vi+en',
                  projectContextHint: stream.name,
                });
                this.storage.updateNoteMarkdownWithOcr(
                  stream.id,
                  saveResult.savedMarkdownPath,
                  ocrResult,
                  'ocr_done',
                );
                this.store.updateRecentNoteStatus(transfer.noteId, 'OCR_DONE');
                const detail = `OCR hoàn tất (${ocrResult.providerName})`;
                this.hooks.onStatusUpdate?.(transfer.noteId, 'OCR_DONE', detail);
                outgoing.push({
                  type: 'NOTE_STATUS_UPDATE',
                  noteId: transfer.noteId,
                  status: 'OCR_DONE',
                  detail,
                });
              }
            } catch {
              // Graceful fallback: keep original image & wrapper .md intact!
            }
          }

          // 2. Optional 3-Layer Safe Plan-Only Agent Trigger (AC-05)
          if (stream.agentTriggerEnabled && stream.agentWorkspacePath) {
            try {
              const trigger =
                this.customAgentTrigger ??
                new AevumInboxAgentTrigger({
                  ...(settings.agentCliCommand
                    ? { cliCommand: settings.agentCliCommand }
                    : {}),
                  toastEnabled: settings.windowsToastEnabled,
                });
              const triggerResult = await trigger.trigger({
                noteId: transfer.noteId,
                streamId: stream.id,
                streamName: stream.name,
                projectWorkspacePath: stream.agentWorkspacePath,
                markdownPath: saveResult.savedMarkdownPath,
                imagePaths: saveResult.savedImagePaths,
                mode: settings.agentTriggerMode,
              });
              if (triggerResult.triggered) {
                this.storage.updateNoteMarkdownStatus(
                  stream.id,
                  saveResult.savedMarkdownPath,
                  'agent_triggered',
                );
                this.store.updateRecentNoteStatus(transfer.noteId, 'AGENT_TRIGGERED');
                this.hooks.onStatusUpdate?.(
                  transfer.noteId,
                  'AGENT_TRIGGERED',
                  triggerResult.detail,
                );
                outgoing.push({
                  type: 'NOTE_STATUS_UPDATE',
                  noteId: transfer.noteId,
                  status: 'AGENT_TRIGGERED',
                  detail: triggerResult.detail,
                });
              }
            } catch {
              // Graceful fallback: saved note remains intact
            }
          }
        }

        this.hooks.onNoteSaved?.(transfer.noteId, transfer.streamId);
      }

      return outgoing;
    } catch (err) {
      return [
        {
          type: 'NOTE_ACK',
          noteId,
          status: 'REJECTED',
          reason: err instanceof Error ? err.message : 'Failed to finalize transfer',
        },
      ];
    } finally {
      this.cleanupTransfer(noteId);
    }
  }

  private cleanupTransfer(noteId: string): void {
    const existing = this.activeTransfers.get(noteId);
    if (!existing) return;
    for (const fileMeta of existing.filesMeta) {
      this.fileIdToNoteId.delete(fileMeta.fileId);
    }
    this.activeTransfers.delete(noteId);
  }
}
