import {
  createPcNodeServer,
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_SIGNALING_URL,
} from './server/app.js';
import { PcWebRtcHost } from './p2p/webrtcNodePeer.js';

const host = process.env['INKDROP_HOST'] ?? DEFAULT_HOST;
const port = Number(process.env['INKDROP_PORT'] ?? DEFAULT_PORT);
const signalingUrl = process.env['INKDROP_SIGNALING_URL'] ?? DEFAULT_SIGNALING_URL;
const dataDir = process.env['INKDROP_DATA_DIR'];

const server = createPcNodeServer({
  host,
  port,
  signalingUrl,
  ...(dataDir ? { dataDir } : {}),
});

const webrtcHost = new PcWebRtcHost({
  store: server.store,
  storage: server.storage,
  signalingUrl,
  hooks: {
    onDevicePaired: () => {
      server.broadcastEvent('devices_updated', server.store.listDevices());
    },
    onNoteSaved: () => {
      server.broadcastEvent('notes_updated', server.store.listRecentNotes(30));
    },
    onStatusUpdate: () => {
      server.broadcastEvent('notes_updated', server.store.listRecentNotes(30));
    },
  },
});

server
  .start()
  .then((info) => {
    const identity = server.store.getIdentity();
    console.log(`[InkDrop PC Node] Listening strictly on ${info.url}`);
    console.log(`[InkDrop PC Node] Device ID: ${identity.deviceId} (${identity.deviceName})`);
    console.log(`[InkDrop PC Node] Data Dir : ${server.store.dataDir}`);

    void webrtcHost.start().catch(() => {
      console.log(
        `[InkDrop PC Node] Signaling (${signalingUrl}) offline — Web GUI running, will retry P2P when signaling is reachable.`,
      );
    });
  })
  .catch((err) => {
    console.error('[InkDrop PC Node] Failed to start:', err);
    process.exit(1);
  });
