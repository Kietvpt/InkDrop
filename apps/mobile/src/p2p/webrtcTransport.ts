import {
  sha256Hex,
  type IPeerTransport,
  type ISignalingAdapter,
  type WireControlMessage,
} from '@inkdrop/protocol';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export interface WebRtcConnectOptions {
  signaling: ISignalingAdapter;
  pcDeviceId: string;
  mobileDeviceId: string;
  iceServers?: RTCIceServer[];
  timeoutMs?: number;
}

/**
 * Browser WebRTC DataChannel transport (DTLS E2EE) with dedicated `control` (JSON)
 * and `binary` (ArrayBuffer) reliable ordered channels.
 */
export class WebRtcPeerTransport implements IPeerTransport {
  private readonly controlHandlers = new Set<(msg: WireControlMessage) => void>();
  private readonly binaryHandlers = new Set<(frame: Uint8Array) => void>();
  private unsubSignaling: (() => void) | null = null;

  private constructor(
    private readonly pc: RTCPeerConnection,
    private readonly controlChannel: RTCDataChannel,
    private readonly binaryChannel: RTCDataChannel,
    unsubSignaling: () => void,
  ) {
    this.unsubSignaling = unsubSignaling;

    this.controlChannel.onmessage = (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as WireControlMessage;
        for (const handler of this.controlHandlers) {
          handler(parsed);
        }
      } catch {
        // Ignore invalid JSON frames
      }
    };

    this.binaryChannel.binaryType = 'arraybuffer';
    this.binaryChannel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        for (const handler of this.binaryHandlers) {
          handler(bytes);
        }
      }
    };
  }

  static async establish(options: WebRtcConnectOptions): Promise<WebRtcPeerTransport> {
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('WebRTC RTCPeerConnection is not supported in this browser');
    }

    const room = await sha256Hex(new TextEncoder().encode(options.pcDeviceId));
    await options.signaling.connect(room, options.mobileDeviceId);

    const pc = new RTCPeerConnection({
      iceServers: options.iceServers ?? DEFAULT_ICE_SERVERS,
    });

    const controlChannel = pc.createDataChannel('control', { ordered: true });
    const binaryChannel = pc.createDataChannel('binary', { ordered: true });
    binaryChannel.binaryType = 'arraybuffer';

    const unsubSignaling = options.signaling.onMessage((msg) => {
      if (msg.room !== room) return;
      if (msg.type === 'answer' && msg.payload) {
        void pc.setRemoteDescription(msg.payload as RTCSessionDescriptionInit).catch(() => {});
      } else if (msg.type === 'ice' && msg.payload) {
        void pc.addIceCandidate(msg.payload as RTCIceCandidateInit).catch(() => {});
      }
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        options.signaling.send({
          type: 'ice',
          room,
          senderId: options.mobileDeviceId,
          targetId: options.pcDeviceId,
          payload: event.candidate.toJSON(),
        });
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    options.signaling.send({
      type: 'offer',
      room,
      senderId: options.mobileDeviceId,
      targetId: options.pcDeviceId,
      payload: offer,
    });

    const timeoutMs = options.timeoutMs ?? 12_000;
    await new Promise<void>((resolve, reject) => {
      let controlOpen = controlChannel.readyState === 'open';
      let binaryOpen = binaryChannel.readyState === 'open';

      const timer = setTimeout(() => {
        unsubSignaling();
        pc.close();
        reject(new Error('PC Node did not respond (PC offline or unreachable)'));
      }, timeoutMs);

      const checkReady = () => {
        if (controlOpen && binaryOpen) {
          clearTimeout(timer);
          resolve();
        }
      };

      controlChannel.onopen = () => {
        controlOpen = true;
        checkReady();
      };
      binaryChannel.onopen = () => {
        binaryOpen = true;
        checkReady();
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          clearTimeout(timer);
          unsubSignaling();
          reject(new Error(`WebRTC connection ${pc.connectionState}`));
        }
      };
    });

    return new WebRtcPeerTransport(pc, controlChannel, binaryChannel, unsubSignaling);
  }

  sendControl(message: WireControlMessage): void {
    if (this.controlChannel.readyState === 'open') {
      this.controlChannel.send(JSON.stringify(message));
    }
  }

  sendBinary(frame: Uint8Array): void {
    if (this.binaryChannel.readyState === 'open') {
      const copy = new Uint8Array(frame.byteLength);
      copy.set(frame);
      this.binaryChannel.send(copy.buffer);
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
    this.unsubSignaling?.();
    this.unsubSignaling = null;
    try {
      this.controlChannel.close();
      this.binaryChannel.close();
      this.pc.close();
    } catch {
      // Ignore close errors
    }
  }
}
