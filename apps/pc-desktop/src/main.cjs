const { app, BrowserWindow, Menu, Tray, nativeImage, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let mainWindow = null;
let tray = null;
let pcServer = null;
let webrtcHost = null;
let isQuitting = false;
let serverUrl = 'http://127.0.0.1:8787';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function getIconPath() {
  return path.join(__dirname, '..', 'build', 'icon.png');
}

async function startEmbeddedPcNode() {
  const bundleUrl = pathToFileURL(
    path.join(__dirname, '..', 'bundled', 'pc-node-bundle.mjs'),
  ).href;
  const pcNode = await import(bundleUrl);

  const host = process.env.INKDROP_HOST || '127.0.0.1';
  const requestedPort = Number(process.env.INKDROP_PORT || 8787);
  const signalingUrl = process.env.INKDROP_SIGNALING_URL || 'ws://127.0.0.1:8788';
  const webGuiDir = path.join(__dirname, '..', 'bundled', 'web-gui');

  const tryListen = async (port) => {
    const srv = pcNode.createPcNodeServer({
      host,
      port,
      signalingUrl,
      webGuiDir,
    });
    const info = await srv.start();
    return { srv, info };
  };

  let started;
  try {
    started = await tryListen(requestedPort);
  } catch {
    // Fallback to an available loopback port if 8787 is already occupied
    started = await tryListen(0);
  }

  pcServer = started.srv;
  serverUrl = started.info.url;

  webrtcHost = new pcNode.PcWebRtcHost({
    store: pcServer.store,
    storage: pcServer.storage,
    signalingUrl,
    hooks: {
      onDevicePaired: () => {
        pcServer.broadcastEvent('devices_updated', pcServer.store.listDevices());
      },
      onNoteSaved: () => {
        pcServer.broadcastEvent('notes_updated', pcServer.store.listRecentNotes(30));
      },
      onStatusUpdate: () => {
        pcServer.broadcastEvent('notes_updated', pcServer.store.listRecentNotes(30));
      },
    },
  });

  void webrtcHost.start().catch(() => {
    // Signaling offline is fine — PC Web GUI remains fully usable locally
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    title: 'InkDrop PC Node',
    icon: getIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  void mainWindow.loadURL(serverUrl);
}

function createTray() {
  const icon = nativeImage.createFromPath(getIconPath());
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip(`InkDrop PC Node (${serverUrl})`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Mở InkDrop',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: `Mở trên trình duyệt (${serverUrl})`,
      click: () => {
        void shell.openExternal(serverUrl);
      },
    },
    { type: 'separator' },
    {
      label: 'Thoát hoàn toàn InkDrop',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  await startEmbeddedPcNode();
  createWindow();
  createTray();
});

app.on('before-quit', async () => {
  isQuitting = true;
  if (webrtcHost) {
    await webrtcHost.stop().catch(() => {});
  }
  if (pcServer) {
    await pcServer.stop().catch(() => {});
  }
});
