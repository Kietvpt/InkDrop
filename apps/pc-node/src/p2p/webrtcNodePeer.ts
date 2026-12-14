import { RTCPeerConnection, type RTCDataChannel } from 'werift';
import {
  decodeBinaryChunkFrame,
  sha256Hex,
  type SignalingMessage,
  type WireControlMessage,
} from '@inkdrop/protocol';
import type { PcNodeStore } from '../config/store.js';
import type { NoteStorageEngine } from '../storage/noteStorage.js';
import { WebSocketSignalingAdapter } from './signalingClient.js';
import { PeerSessionHandler, type PeerSessionHooks } from './peerManager.js';

export interface PcWebRtcHostOptions {
  store: PcNodeStore;
  storage: NoteStorageEngine;
  signalingUrl: string;
  iceServers?: Array<{ urls: string; username?: string; credential?: string }>;
  hooks?: PeerSessionHooks;
}

interface ActivePeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  handler: PeerSessionHandler;
  controlChannel: RTCDataChannel | null;
}

const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/**
 * Pure-TypeScript Node WebRTC DataChannel host (powered by werift).
 * Connects to the stateless Signaling Worker on room = sha256(pcDeviceId),
 * answers Mobile WebRTC offers, and wires DTLS-encrypted `control` & `binary`
 * DataChannels directly into PeerSessionHandler.
 */
export class PcWebRtcHost {
  private readonly signaling: WebSocketSignalingAdapter;
  private readonly peers = new Map<string, ActivePeerEntry>();
  private unsubSignaling: (() => void) | null = null;
  private room = '';
  private pcDeviceId = '';

  constructor(private readonly options: PcWebRtcHostOptions) {
    this.signaling = new WebSocketSignalingAdapter(options.signalingUrl);
  }

  async start(): Promise<void> {
    this.pcDeviceId = this.options.store.getIdentity().deviceId;
    this.room = await sha256Hex(this.pcDeviceId);

    this.unsubSignaling = this.signaling.onMessage((msg) => {
      void this.handleSignalingMessage(msg).catch(() => {});
    });

    await this.signaling.connect(this.room, this.pcDeviceId);
  }

  broadcastStreamsUpdate(): void {
    const syncMsg: WireControlMessage = {
      type: 'FOLDER_STREAMS_SYNC',
      streams: this.options.store.listPublicStreams(),
    };
    const encoded = JSON.stringify(syncMsg);
    for (const entry of this.peers.values()) {
      if (
        entry.handler.isAuthenticated() &&
        entry.controlChannel &&
        entry.controlChannel.readyState === 'open'
      ) {
        entry.controlChannel.send(encoded);
      }
    }
  }

  async stop(): Promise<void> {
    this.unsubSignaling?.();
    this.unsubSignaling = null;
    this.signaling.disconnect();
    for (const entry of this.peers.values()) {
      try {
        await entry.pc.close();
      } catch {
        // Ignore close errors
      }
    }
    this.peers.clear();
  }

  private async handleSignalingMessage(msg: SignalingMessage): Promise<void> {
    if (msg.room !== this.room) return;
    const remotePeerId = msg.senderId;
    if (!remotePeerId || remotePeerId === this.pcDeviceId) return;

    if (msg.type === 'offer' && msg.payload) {
      await this.handleOffer(remotePeerId, msg.payload);
      return;
    }

    if (msg.type === 'ice' && msg.payload) {
      const existing = this.peers.get(remotePeerId);
      if (existing) {
        await existing.pc.addIceCandidate(msg.payload as never).catch(() => {});
      }
    }
  }

  private async handleOffer(remotePeerId: string, offerPayload: unknown): Promise<void> {
    // Clean up any stale peer connection from same mobile peer
    const prev = this.peers.get(remotePeerId);
    if (prev) {
      await prev.pc.close().catch(() => {});
      this.peers.delete(remotePeerId);
    }

    const pc = new RTCPeerConnection({
      iceServers: this.options.iceServers ?? DEFAULT_STUN_SERVERS,
    });
    const handler = new PeerSessionHandler(
      this.options.store,
      this.options.storage,
      this.options.hooks,
    );

    const entry: ActivePeerEntry = {
      peerId: remotePeerId,
      pc,
      handler,
      controlChannel: null,
    };
    this.peers.set(remotePeerId, entry);

    pc.onIceCandidate.subscribe((candidate) => {
      if (candidate) {
        this.signaling.send({
          type: 'ice',
          room: this.room,
          senderId: this.pcDeviceId,
          targetId: remotePeerId,
          payload: candidate.toJSON(),
        });
      }
    });

    pc.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed' || state === 'disconnected') {
        if (this.peers.get(remotePeerId) === entry) {
          this.peers.delete(remotePeerId);
        }
      }
    });

    pc.onDataChannel.subscribe((dc) => {
      if (dc.label === 'control') {
        entry.controlChannel = dc;
        dc.onMessage.subscribe((raw) => {
          void this.handleControlRaw(entry, dc, raw);
        });
      } else if (dc.label === 'binary') {
        dc.onMessage.subscribe((raw) => {
          try {
            const bytes =
              raw instanceof Uint8Array
                ? raw
                : Buffer.isBuffer(raw)
                  ? new Uint8Array(raw)
                  : new TextEncoder().encode(String(raw));
            const frame = decodeBinaryChunkFrame(bytes);
            entry.handler.handleBinaryChunk(frame);
          } catch {
            // Invalid binary frame ignored; NOTE_COMMIT will reject cleanly
          }
        });
      }
    });

    await pc.setRemoteDescription(offerPayload as never);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    this.signaling.send({
      type: 'answer',
      room: this.room,
      senderId: this.pcDeviceId,
      targetId: remotePeerId,
      payload: answer,
    });
  }

  private async handleControlRaw(
    entry: ActivePeerEntry,
    dc: RTCDataChannel,
    raw: string | Buffer,
  ): Promise<void> {
    try {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      const parsed = JSON.parse(text) as WireControlMessage;
      const responses = await entry.handler.handleControlMessage(parsed);
      for (const res of responses) {
        if (dc.readyState === 'open') {
          dc.send(JSON.stringify(res));
        }
      }
    } catch {
      // Ignore malformed JSON frames
    }
  }
}
