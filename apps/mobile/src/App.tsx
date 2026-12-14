import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Droplet,
  FolderOpen,
  Inbox,
  QrCode,
  Wifi,
  WifiOff,
  ShieldAlert,
  Loader2,
} from 'lucide-react';
import type { FolderStreamPublic } from '@inkdrop/protocol';
import { OfflineNoteQueue } from './queue/offlineQueue.js';
import type { QueuedNote } from './capture/imageValidator.js';
import {
  clearStoredPairing,
  loadStoredPairing,
  saveStoredPairing,
  type PairedPcConfig,
} from './p2p/pairingManager.js';
import {
  MobileSyncEngine,
  type MobileConnectionState,
} from './p2p/syncEngine.js';
import { BrowserWebSocketSignaling } from './p2p/signalingClient.js';
import { WebRtcPeerTransport } from './p2p/webrtcTransport.js';
import { StreamsView } from './ui/StreamsView.js';
import { DropSheet } from './ui/DropSheet.js';
import { QueueView } from './ui/QueueView.js';
import { PairView } from './ui/PairView.js';

type ActiveTab = 'streams' | 'queue' | 'pair';

export const App: React.FC = () => {
  const queue = useMemo(() => new OfflineNoteQueue(), []);
  const engine = useMemo(() => new MobileSyncEngine(queue), [queue]);

  const [tab, setTab] = useState<ActiveTab>('streams');
  const [pairedPc, setPairedPc] = useState<PairedPcConfig | null>(() =>
    loadStoredPairing(),
  );
  const [connectionState, setConnectionState] = useState<MobileConnectionState>(() =>
    loadStoredPairing() ? 'offline' : 'unpaired',
  );
  const [streams, setStreams] = useState<FolderStreamPublic[]>(() => {
    const initialPairing = loadStoredPairing();
    if (!initialPairing) {
      engine.setCachedStreams([]);
      return [];
    }
    return engine.getCachedStreams();
  });
  const [notes, setNotes] = useState<QueuedNote[]>([]);
  const [activeStreamForCapture, setActiveStreamForCapture] =
    useState<FolderStreamPublic | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const refreshNotes = useCallback(async () => {
    const all = await queue.listAll();
    setNotes(all);
  }, [queue]);

  useEffect(() => {
    void refreshNotes();
    engine.setOnPairingUpgraded((upgraded) => {
      saveStoredPairing(upgraded);
      setPairedPc(upgraded);
    });
    const unsub = engine.subscribe(() => {
      setConnectionState(pairedPc ? engine.getConnectionState() : 'unpaired');
      setStreams(engine.getCachedStreams());
      void refreshNotes();
    });
    return unsub;
  }, [engine, pairedPc, refreshNotes]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const attemptP2pConnect = useCallback(
    async (config: PairedPcConfig) => {
      setConnectionState('connecting');
      const signaling = new BrowserWebSocketSignaling(config.signalingUrl);
      try {
        const transport = await WebRtcPeerTransport.establish({
          signaling,
          pcDeviceId: config.pcDeviceId,
          mobileDeviceId: config.mobileDeviceId,
          timeoutMs: 8_000,
        });
        await engine.connect(transport, config);
      } catch {
        signaling.disconnect();
        setConnectionState('offline');
      }
    },
    [engine],
  );

  const handlePaired = (config: PairedPcConfig) => {
    saveStoredPairing(config);
    setPairedPc(config);
    setConnectionState('offline');
    showToast(`Đã lưu cấu hình ghép đôi: ${config.pcName}`);
    void attemptP2pConnect(config);
  };

  const handleUnpair = () => {
    engine.disconnect();
    engine.setCachedStreams([]);
    clearStoredPairing();
    setPairedPc(null);
    setStreams([]);
    setConnectionState('unpaired');
    showToast('Đã hủy ghép đôi thiết bị');
  };

  const handleDropNote = async (note: QueuedNote) => {
    await queue.enqueue(note);
    await refreshNotes();
    if (engine.getConnectionState() === 'online') {
      void engine.drainQueue();
      showToast('Đang đẩy ghi chú thẳng về PC...');
    } else {
      showToast('PC đang Offline — đã lưu an toàn vào hàng đợi IndexedDB');
    }
    setTab('queue');
  };

  const pendingCount = notes.filter(
    (n) => n.status === 'PENDING' || n.status === 'SENDING',
  ).length;

  const isOnline = connectionState === 'online';

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col bg-[#090d16] text-slate-100">
      {/* Top Header (Edge-to-Edge Safe Area aware for Android 15+ & iOS notch) */}
      <header
        className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#090d16]/95 px-4 pb-3 backdrop-blur"
        style={{ paddingTop: 'calc(0.875rem + var(--inkdrop-safe-top))' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Droplet className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-100">
                InkDrop
              </h1>
              <p className="text-[10px] text-slate-400">
                {pairedPc ? pairedPc.pcName : 'Pure P2P Note Capture'}
              </p>
            </div>
          </div>

          {/* Live Connection Status Pill */}
          <button
            type="button"
            onClick={() => {
              if (pairedPc) {
                void attemptP2pConnect(pairedPc);
              } else {
                setTab('pair');
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold transition ${
              connectionState === 'online'
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                : connectionState === 'connecting'
                  ? 'border-sky-500/35 bg-sky-500/15 text-sky-300'
                  : connectionState === 'revoked'
                    ? 'border-rose-500/35 bg-rose-500/15 text-rose-300'
                    : connectionState === 'unpaired'
                      ? 'border-slate-700 bg-slate-800/80 text-slate-300'
                      : 'border-amber-500/35 bg-amber-500/15 text-amber-300'
            }`}
          >
            {connectionState === 'online' && <Wifi className="h-3.5 w-3.5" />}
            {connectionState === 'connecting' && (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            )}
            {connectionState === 'revoked' && <ShieldAlert className="h-3.5 w-3.5" />}
            {(connectionState === 'offline' || connectionState === 'unpaired') && (
              <WifiOff className="h-3.5 w-3.5" />
            )}
            <span>
              {connectionState === 'online'
                ? 'PC Online'
                : connectionState === 'connecting'
                  ? 'Đang nối P2P...'
                  : connectionState === 'revoked'
                    ? 'Bị thu hồi'
                    : connectionState === 'unpaired'
                      ? 'Chưa ghép đôi'
                      : pendingCount > 0
                        ? `PC Offline · ${pendingCount} chờ`
                        : 'PC Offline'}
            </span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main
        className="flex-1 px-4 pt-4"
        style={{ paddingBottom: 'calc(6.5rem + var(--inkdrop-safe-bottom))' }}
      >
        {toast && (
          <div className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3.5 py-2.5 text-xs font-medium text-emerald-200">
            {toast}
          </div>
        )}

        {tab === 'streams' && (
          <StreamsView
            streams={pairedPc ? streams : []}
            isPaired={pairedPc !== null}
            onSelectStreamForCapture={(s) => setActiveStreamForCapture(s)}
            onGoToPair={() => setTab('pair')}
          />
        )}

        {tab === 'queue' && (
          <QueueView
            notes={notes}
            streams={streams}
            progress={engine.getSyncProgress()}
            isOnline={isOnline}
            onSyncNow={() => void engine.drainQueue()}
            onReassignStream={async (noteId, newStreamId) => {
              await engine.reassignAndRetry(noteId, newStreamId);
              await refreshNotes();
              showToast('Đã chuyển luồng và đưa lại vào hàng đợi');
            }}
            onDeleteNote={async (noteId) => {
              await queue.remove(noteId);
              await refreshNotes();
            }}
          />
        )}

        {tab === 'pair' && (
          <PairView
            pairedPc={pairedPc}
            connectionState={connectionState}
            revokedReason={engine.getRevokedReason()}
            onPaired={handlePaired}
            onReconnect={() => {
              if (pairedPc) void attemptP2pConnect(pairedPc);
            }}
            onUnpair={handleUnpair}
          />
        )}
      </main>

      {/* Bottom Thumb-Zone Navigation (Safe Area aware for Android 3-button & Gesture Nav) */}
      <nav
        aria-label="Điều hướng chính"
        className="fixed bottom-0 left-1/2 z-40 w-full max-w-md -translate-x-1/2 border-t border-slate-800/90 bg-[#0b101d]/95 px-2 pt-2 backdrop-blur"
        style={{ paddingBottom: 'calc(0.5rem + var(--inkdrop-safe-bottom))' }}
      >
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => setTab('streams')}
            className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition ${
              tab === 'streams'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FolderOpen className="h-5 w-5" />
            <span>Luồng</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('queue')}
            className={`relative flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition ${
              tab === 'queue'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Inbox className="h-5 w-5" />
            <span>Hàng đợi</span>
            {pendingCount > 0 && (
              <span className="absolute right-6 top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-400 px-1 font-mono text-[9px] font-bold text-slate-950">
                {pendingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('pair')}
            className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition ${
              tab === 'pair'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <QrCode className="h-5 w-5" />
            <span>Ghép đôi</span>
          </button>
        </div>
      </nav>

      {/* 1-Tap Capture & Drop Sheet */}
      <DropSheet
        stream={activeStreamForCapture}
        isOnline={isOnline}
        onClose={() => setActiveStreamForCapture(null)}
        onDropNote={handleDropNote}
      />
    </div>
  );
};
