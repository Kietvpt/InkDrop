import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RTCPeerConnection } from 'werift';
import {
  encodeBinaryChunkFrame,
  randomBase64Url,
  sha256Hex,
  signHelloAuth,
  splitToChunks,
  type WireControlMessage,
} from '@inkdrop/protocol';
import { createLocalSignalingServer } from '../../signaling-worker/src/devServer.js';
import {
  NoteStorageEngine,
  PcNodeStore,
  PcWebRtcHost,
  WebSocketSignalingAdapter,
} from '../src/index.js';

function makeValidJpeg(size = 24_000): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) {
    bytes[i] = (i * 29) & 0xff;
  }
  return bytes;
}

describe('SDD-004: Real E2E WebRTC DataChannel (werift) & In-Band DTLS Pairing (AC-01)', () => {
  let tempRoot: string;
  let dataDir: string;
  let streamDir: string;
  let signalServer: ReturnType<typeof createLocalSignalingServer> | null = null;
  let pcHost: PcWebRtcHost | null = null;
  let clientPc: RTCPeerConnection | null = null;
  let clientSignal: WebSocketSignalingAdapter | null = null;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-sdd004-webrtc-'));
    dataDir = path.join(tempRoot, 'data');
    streamDir = path.join(tempRoot, 'notes');
    fs.mkdirSync(streamDir, { recursive: true });
  });

  afterEach(async () => {
    clientPc?.close();
    clientPc = null;
    clientSignal?.disconnect();
    clientSignal = null;
    await pcHost?.stop();
    pcHost = null;
    await signalServer?.stop();
    signalServer = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('pairs via PAIR_REQUEST over real WebRTC DTLS DataChannel, rejects replay, authenticates, and saves a multi-chunk photo atomically', async () => {
    signalServer = createLocalSignalingServer({ host: '127.0.0.1', port: 0 });
    const { url: signalingUrl } = await signalServer.start();

    const store = new PcNodeStore(dataDir);
    const storage = new NoteStorageEngine(store);
    const stream = store.createStream({
      name: 'UIPorge',
      targetPath: streamDir,
      ocrMode: 'off',
      agentTriggerEnabled: false,
    });
    const pairing = store.createPairingSession(signalingUrl);

    pcHost = new PcWebRtcHost({
      store,
      storage,
      signalingUrl,
      iceServers: [], // Localhost direct ICE for deterministic CI speed
    });
    await pcHost.start();

    // Real WebRTC Client Peer connecting via SignalingServer
    const pcDeviceId = store.getIdentity().deviceId;
    const room = await sha256Hex(pcDeviceId);
    const mobileDeviceId = 'INK-MOB4-AAAA-BBBB';

    clientSignal = new WebSocketSignalingAdapter(signalingUrl);
    await clientSignal.connect(room, mobileDeviceId);

    clientPc = new RTCPeerConnection({ iceServers: [] });
    const controlDc = clientPc.createDataChannel('control', { ordered: true });
    const binaryDc = clientPc.createDataChannel('binary', { ordered: true });

    const received: WireControlMessage[] = [];
    const waiters: Array<(msg: WireControlMessage) => void> = [];
    controlDc.onMessage.subscribe((raw) => {
      const parsed = JSON.parse(String(raw)) as WireControlMessage;
      received.push(parsed);
      while (waiters.length > 0) {
        waiters.shift()?.(parsed);
      }
    });

    const waitForMessage = (
      predicate: (m: WireControlMessage) => boolean,
      timeoutMs = 8000,
    ): Promise<WireControlMessage> => {
      const existing = received.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Timed out waiting for WebRTC control message')),
          timeoutMs,
        );
        const check = (m: WireControlMessage) => {
          if (predicate(m)) {
            clearTimeout(timer);
            resolve(m);
          } else {
            waiters.push(check);
          }
        };
        waiters.push(check);
      });
    };

    clientSignal.onMessage((msg) => {
      if (msg.room !== room) return;
      if (msg.type === 'answer' && msg.payload) {
        void clientPc?.setRemoteDescription(msg.payload as never).catch(() => {});
      } else if (msg.type === 'ice' && msg.payload) {
        void clientPc?.addIceCandidate(msg.payload as never).catch(() => {});
      }
    });

    clientPc.onIceCandidate.subscribe((cand) => {
      if (cand) {
        clientSignal?.send({
          type: 'ice',
          room,
          senderId: mobileDeviceId,
          targetId: pcDeviceId,
          payload: cand.toJSON(),
        });
      }
    });

    const channelsOpen = new Promise<void>((resolve, reject) => {
      let cOpen = false;
      let bOpen = false;
      const timer = setTimeout(() => reject(new Error('DataChannels failed to open')), 8000);
      const maybeDone = () => {
        if (cOpen && bOpen) {
          clearTimeout(timer);
          resolve();
        }
      };
      controlDc.stateChanged.subscribe((s) => {
        if (s === 'open') {
          cOpen = true;
          maybeDone();
        }
      });
      binaryDc.stateChanged.subscribe((s) => {
        if (s === 'open') {
          bOpen = true;
          maybeDone();
        }
      });
    });

    const offer = await clientPc.createOffer();
    await clientPc.setLocalDescription(offer);
    clientSignal.send({
      type: 'offer',
      room,
      senderId: mobileDeviceId,
      targetId: pcDeviceId,
      payload: offer,
    });

    await channelsOpen;

    // 1. Complete in-band DTLS pairing via PAIR_REQUEST
    controlDc.send(
      JSON.stringify({
        type: 'PAIR_REQUEST',
        pairingCode: pairing.pairingCode,
        pairingSecret: pairing.pairingSecret,
        mobileDeviceId,
        mobileName: 'Sir Android Real',
      } satisfies WireControlMessage),
    );

    const pairOk = (await waitForMessage((m) => m.type === 'PAIR_OK')) as Extract<
      WireControlMessage,
      { type: 'PAIR_OK' }
    >;
    expect(pairOk.deviceToken.length).toBeGreaterThanOrEqual(32);
    expect(pairOk.pcDeviceId).toBe(pcDeviceId);

    const streamsSync = (await waitForMessage(
      (m) => m.type === 'FOLDER_STREAMS_SYNC',
    )) as Extract<WireControlMessage, { type: 'FOLDER_STREAMS_SYNC' }>;
    expect(streamsSync.streams).toHaveLength(1);
    expect(streamsSync.streams[0]?.id).toBe(stream.id);
    expect('targetPath' in (streamsSync.streams[0] as unknown as Record<string, unknown>)).toBe(
      false,
    );

    // 2. Replay same one-time pairing secret must be REJECTED (Red Line #5)
    controlDc.send(
      JSON.stringify({
        type: 'PAIR_REQUEST',
        pairingCode: pairing.pairingCode,
        pairingSecret: pairing.pairingSecret,
        mobileDeviceId: 'INK-EVIL-0000-1111',
        mobileName: 'Attacker',
      } satisfies WireControlMessage),
    );
    const pairRej = await waitForMessage((m) => m.type === 'PAIR_REJECTED');
    expect(pairRej.type).toBe('PAIR_REJECTED');

    // 3. Re-authenticate with long-term deviceToken via HELLO_AUTH
    const ts = Date.now();
    const nonce = randomBase64Url(16);
    const sig = await signHelloAuth({
      deviceToken: pairOk.deviceToken,
      mobileDeviceId,
      pcDeviceId,
      timestamp: ts,
      nonce,
    });
    controlDc.send(
      JSON.stringify({
        type: 'HELLO_AUTH',
        mobileDeviceId,
        mobileName: 'Sir Android Real',
        pcDeviceId,
        timestamp: ts,
        nonce,
        hmacSignature: sig,
      } satisfies WireControlMessage),
    );
    await waitForMessage((m) => m.type === 'AUTH_OK');

    // 4. Send real 24 KB photo split into 16 KB chunks over binary WebRTC DataChannel
    const jpeg = makeValidJpeg(24_000);
    const hash = await sha256Hex(jpeg);
    const noteId = '01WEBRTCREALNOTE01';
    const chunks = splitToChunks(`${noteId}-p1`, jpeg);

    controlDc.send(
      JSON.stringify({
        type: 'NOTE_BEGIN',
        noteId,
        streamId: stream.id,
        capturedAt: '2026-12-14T20:15:00+07:00',
        tags: ['#real-webrtc'],
        files: [
          {
            fileId: `${noteId}-p1`,
            mimeType: 'image/jpeg',
            sizeBytes: jpeg.byteLength,
            sha256: hash,
            totalChunks: chunks.length,
          },
        ],
      } satisfies WireControlMessage),
    );

    for (const chunk of chunks) {
      binaryDc.send(Buffer.from(encodeBinaryChunkFrame(chunk)));
    }

    controlDc.send(
      JSON.stringify({
        type: 'NOTE_COMMIT',
        noteId,
      } satisfies WireControlMessage),
    );

    const ack = (await waitForMessage(
      (m) => m.type === 'NOTE_ACK' && m.noteId === noteId,
    )) as Extract<WireControlMessage, { type: 'NOTE_ACK' }>;
    expect(ack.status).toBe('SAVED');
    expect(ack.savedDateFolder).toBe('2026-12-14');

    const savedDir = path.join(streamDir, '2026-12-14');
    expect(fs.existsSync(savedDir)).toBe(true);
    expect(fs.readdirSync(savedDir).some((f) => f.endsWith('.jpg'))).toBe(true);
  });
});
