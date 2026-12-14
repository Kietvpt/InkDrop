export interface RoomSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SignalingEnvelope {
  type: 'join' | 'offer' | 'answer' | 'ice' | 'peer_online' | 'peer_offline' | 'error';
  room: string;
  senderId?: string;
  targetId?: string;
  payload?: unknown;
}

export const MAX_SIGNALING_FRAME_BYTES = 32 * 1024; // 32 KB hard cap — SDP/ICE only, never images!

/**
 * Pure stateless in-memory room hub (Zero storage, zero media inspection).
 * Shared by local dev WebSocket server and Cloudflare Workers Durable Object.
 */
export class SignalingRoomHub {
  private readonly rooms = new Map<string, Map<string, RoomSocket>>();
  private readonly socketMeta = new Map<RoomSocket, { room: string; peerId: string }>();

  handleMessage(socket: RoomSocket, rawMessage: string): void {
    if (rawMessage.length > MAX_SIGNALING_FRAME_BYTES) {
      socket.send(
        JSON.stringify({
          type: 'error',
          room: '',
          payload: 'Signaling frame exceeds 32 KB limit (media payloads are forbidden)',
        }),
      );
      return;
    }

    let msg: SignalingEnvelope;
    try {
      msg = JSON.parse(rawMessage) as SignalingEnvelope;
    } catch {
      socket.send(JSON.stringify({ type: 'error', room: '', payload: 'Invalid JSON frame' }));
      return;
    }

    if (!msg || typeof msg.type !== 'string' || typeof msg.room !== 'string' || !msg.room) {
      socket.send(JSON.stringify({ type: 'error', room: '', payload: 'Missing type or room' }));
      return;
    }

    if (msg.type === 'join') {
      const peerId = typeof msg.senderId === 'string' && msg.senderId ? msg.senderId : 'anon';
      this.detach(socket);
      let peers = this.rooms.get(msg.room);
      if (!peers) {
        peers = new Map();
        this.rooms.set(msg.room, peers);
      }
      peers.set(peerId, socket);
      this.socketMeta.set(socket, { room: msg.room, peerId });

      // Notify existing peers in room that a peer came online
      const onlineEvent = JSON.stringify({
        type: 'peer_online',
        room: msg.room,
        senderId: peerId,
      });
      for (const [otherId, otherSocket] of peers.entries()) {
        if (otherId !== peerId) {
          otherSocket.send(onlineEvent);
          // Also inform the joining peer of already-connected peers
          socket.send(
            JSON.stringify({
              type: 'peer_online',
              room: msg.room,
              senderId: otherId,
            }),
          );
        }
      }
      return;
    }

    if (msg.type === 'offer' || msg.type === 'answer' || msg.type === 'ice') {
      const meta = this.socketMeta.get(socket);
      if (!meta || meta.room !== msg.room) {
        socket.send(JSON.stringify({ type: 'error', room: msg.room, payload: 'Join room first' }));
        return;
      }
      const peers = this.rooms.get(msg.room);
      if (!peers) return;

      const forwarded = JSON.stringify({
        ...msg,
        senderId: meta.peerId,
      });

      if (msg.targetId) {
        const target = peers.get(msg.targetId);
        target?.send(forwarded);
      } else {
        for (const [otherId, otherSocket] of peers.entries()) {
          if (otherId !== meta.peerId) {
            otherSocket.send(forwarded);
          }
        }
      }
    }
  }

  detach(socket: RoomSocket): void {
    const meta = this.socketMeta.get(socket);
    if (!meta) return;
    this.socketMeta.delete(socket);
    const peers = this.rooms.get(meta.room);
    if (!peers) return;
    peers.delete(meta.peerId);

    const offlineEvent = JSON.stringify({
      type: 'peer_offline',
      room: meta.room,
      senderId: meta.peerId,
    });
    for (const otherSocket of peers.values()) {
      otherSocket.send(offlineEvent);
    }
    if (peers.size === 0) {
      this.rooms.delete(meta.room);
    }
  }
}
