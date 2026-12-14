import type { ISignalingAdapter, SignalingMessage } from '@inkdrop/protocol';

export class BrowserWebSocketSignaling implements ISignalingAdapter {
  private ws: WebSocket | null = null;
  private readonly listeners = new Set<(message: SignalingMessage) => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedManually = false;
  private currentRoom = '';
  private currentPeerId = '';

  constructor(private readonly signalingUrl: string) {}

  connect(room: string, peerId: string): Promise<void> {
    this.closedManually = false;
    this.currentRoom = room;
    this.currentPeerId = peerId;

    return new Promise((resolve, reject) => {
      if (typeof WebSocket === 'undefined') {
        reject(new Error('WebSocket is not available in this environment'));
        return;
      }

      const ws = new WebSocket(this.signalingUrl);
      this.ws = ws;
      let settled = false;

      ws.onopen = () => {
        settled = true;
        this.send({ type: 'join', room, senderId: peerId });
        resolve();
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Failed to connect signaling server: ${this.signalingUrl}`));
        }
      };

      ws.onmessage = (event) => {
        try {
          const text = typeof event.data === 'string' ? event.data : '';
          if (!text) return;
          const parsed = JSON.parse(text) as SignalingMessage;
          for (const listener of this.listeners) {
            listener(parsed);
          }
        } catch {
          // Ignore malformed signaling frame
        }
      };

      ws.onclose = () => {
        if (!this.closedManually && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.closedManually) {
              void this.connect(this.currentRoom, this.currentPeerId).catch(() => {});
            }
          }, 5000);
        }
      };
    });
  }

  send(message: SignalingMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  onMessage(handler: (message: SignalingMessage) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  disconnect(): void {
    this.closedManually = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
