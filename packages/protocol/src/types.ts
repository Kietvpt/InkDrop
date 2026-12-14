export const PROTOCOL_VERSION = 1 as const;
export const CHUNK_SIZE_BYTES = 16 * 1024; // 16 KB optimal WebRTC SCTP chunk
export const MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB per photo
export const MAX_FILES_PER_NOTE = 10;
export const AUTH_REPLAY_WINDOW_MS = 60_000; // ±60s
export const DEFAULT_PAIRING_TTL_MS = 5 * 60_000; // 5 minutes

export type OcrMode = 'off' | 'gemini' | 'ollama-local';

export interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
  createdAt: string;
}

export interface PairingQrPayload {
  v: typeof PROTOCOL_VERSION;
  pcDeviceId: string;
  pcName: string;
  signalingUrl: string;
  pairingCode: string;
  pairingSecret: string;
  expiresAt: string;
}

export interface FolderStreamPublic {
  id: string;
  name: string;
  icon: string;
  color: string;
  ocrMode: OcrMode;
  agentTriggerEnabled: boolean;
}

export interface NoteFileMeta {
  fileId: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  totalChunks: number;
}

export type NoteAckStatus = 'SAVED' | 'DUPLICATE_IGNORED' | 'REJECTED';

export type NotePipelineStatus =
  | 'SAVED'
  | 'OCR_DONE'
  | 'AGENT_TRIGGERED'
  | 'PLAN_READY';

export type WireControlMessage =
  | {
      type: 'PAIR_REQUEST';
      pairingCode: string;
      pairingSecret: string;
      mobileDeviceId: string;
      mobileName: string;
    }
  | {
      type: 'PAIR_OK';
      pcDeviceId: string;
      pcName: string;
      mobileDeviceId: string;
      deviceToken: string;
    }
  | {
      type: 'PAIR_REJECTED';
      reason: string;
    }
  | {
      type: 'HELLO_AUTH';
      mobileDeviceId: string;
      mobileName: string;
      pcDeviceId: string;
      timestamp: number;
      nonce: string;
      hmacSignature: string;
    }
  | {
      type: 'AUTH_OK';
      pcDeviceId: string;
      pcName: string;
      mobileDeviceId: string;
    }
  | {
      type: 'AUTH_REVOKED';
      reason: string;
    }
  | {
      type: 'FOLDER_STREAMS_SYNC';
      streams: FolderStreamPublic[];
    }
  | {
      type: 'NOTE_BEGIN';
      noteId: string;
      streamId: string;
      capturedAt: string;
      tags: string[];
      caption?: string;
      files: NoteFileMeta[];
    }
  | {
      type: 'NOTE_COMMIT';
      noteId: string;
    }
  | {
      type: 'NOTE_ACK';
      noteId: string;
      status: NoteAckStatus;
      savedDateFolder?: string;
      reason?: string;
    }
  | {
      type: 'NOTE_STATUS_UPDATE';
      noteId: string;
      status: NotePipelineStatus;
      detail?: string;
    };

export interface BinaryChunkFrame {
  fileId: string;
  chunkIndex: number;
  totalChunks: number;
  payload: Uint8Array;
}

export type SignalingMessageType =
  | 'join'
  | 'offer'
  | 'answer'
  | 'ice'
  | 'peer_online'
  | 'peer_offline'
  | 'error';

export interface SignalingMessage {
  type: SignalingMessageType;
  room: string;
  senderId?: string;
  targetId?: string;
  payload?: unknown;
}

export interface ISignalingAdapter {
  connect(room: string, peerId: string): Promise<void>;
  send(message: SignalingMessage): void;
  onMessage(handler: (message: SignalingMessage) => void): () => void;
  disconnect(): void;
}

export interface IPeerTransport {
  sendControl(message: WireControlMessage): void;
  sendBinary(frame: Uint8Array): void;
  onControl(handler: (message: WireControlMessage) => void): () => void;
  onBinary(handler: (frame: Uint8Array) => void): () => void;
  close(): void;
}

export interface OcrInput {
  noteId: string;
  imagePaths: string[];
  languageHint?: string;
  projectContextHint?: string;
}

export interface OcrResult {
  title: string;
  markdownBody: string;
  detectedTasks: string[];
  providerName: string;
  durationMs: number;
}

export interface IOcrProvider {
  readonly id: string;
  isAvailable(): Promise<boolean>;
  extractMarkdown(input: OcrInput): Promise<OcrResult>;
}

export interface AgentTriggerPayload {
  noteId: string;
  streamId: string;
  streamName: string;
  projectWorkspacePath: string;
  markdownPath: string;
  imagePaths: string[];
  mode: 'plan-only' | 'inbox-only';
}

export interface AgentTriggerResult {
  triggered: boolean;
  mode: 'plan-only' | 'inbox-only';
  detail: string;
}

export interface IAgentTrigger {
  readonly id: string;
  trigger(payload: AgentTriggerPayload): Promise<AgentTriggerResult>;
}
