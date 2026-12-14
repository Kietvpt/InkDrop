import React, { useEffect, useRef, useState } from 'react';
import {
  QrCode,
  KeyRound,
  ShieldCheck,
  Laptop,
  RefreshCw,
  Unlink,
  AlertCircle,
  Camera,
  X,
} from 'lucide-react';
import {
  createManualPairingConfig,
  parsePairingQrJson,
  type PairedPcConfig,
} from '../p2p/pairingManager.js';
import type { MobileConnectionState } from '../p2p/syncEngine.js';

interface PairViewProps {
  pairedPc: PairedPcConfig | null;
  connectionState: MobileConnectionState;
  revokedReason: string | null;
  onPaired: (config: PairedPcConfig) => void;
  onReconnect: () => void;
  onUnpair: () => void;
}

export const PairView: React.FC<PairViewProps> = ({
  pairedPc,
  connectionState,
  revokedReason,
  onPaired,
  onReconnect,
  onUnpair,
}) => {
  const [mode, setMode] = useState<'qr' | 'manual'>('qr');
  const [qrInput, setQrInput] = useState('');
  const [mobileName, setMobileName] = useState('Sir Android');

  // Manual form fields
  const [pcDeviceId, setPcDeviceId] = useState('');
  const [pcName, setPcName] = useState('InkDrop PC');
  const [pairingCode, setPairingCode] = useState('');
  const [signalingUrl, setSignalingUrl] = useState('ws://127.0.0.1:8788');
  const [pairingSecret, setPairingSecret] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [scanningQr, setScanningQr] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  const stopQrCamera = () => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setScanningQr(false);
  };

  useEffect(() => {
    return () => stopQrCamera();
  }, []);

  const startQrCamera = async () => {
    setError(null);
    setSuccessMsg(null);
    const BarcodeDetectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts: { formats: string[] }) => {
          detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;

    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Trình duyệt không hỗ trợ Camera trực tiếp — hãy dán QR JSON bên dưới.');
      return;
    }
    if (!BarcodeDetectorCtor) {
      setError('Thiết bị chưa hỗ trợ BarcodeDetector — hãy dùng Chrome/Android APK hoặc dán QR JSON.');
      return;
    }

    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = mediaStream;
      setScanningQr(true);

      const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          void videoRef.current.play().catch(() => {});
        }
      }, 60);

      scanTimerRef.current = window.setInterval(() => {
        const video = videoRef.current;
        if (!video || video.readyState < 2) return;
        void detector
          .detect(video)
          .then((codes) => {
            const rawValue = codes[0]?.rawValue?.trim();
            if (!rawValue) return;
            try {
              const config = parsePairingQrJson(rawValue, { mobileName });
              stopQrCamera();
              onPaired(config);
              setSuccessMsg(`Đã quét QR & ghép đôi với ${config.pcName}`);
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Mã QR không hợp lệ');
              stopQrCamera();
            }
          })
          .catch(() => {});
      }, 400);
    } catch {
      stopQrCamera();
      setError('Không mở được Camera. Vui lòng cấp quyền Camera hoặc dán QR JSON.');
    }
  };

  const handleQrSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    try {
      const config = parsePairingQrJson(qrInput.trim(), { mobileName });
      onPaired(config);
      setQrInput('');
      setSuccessMsg(`Đã ghép đôi với ${config.pcName} (${config.pcDeviceId})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mã QR không hợp lệ');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    try {
      const config = createManualPairingConfig({
        pcDeviceId,
        pcName,
        signalingUrl,
        pairingCode,
        pairingSecret,
        mobileName,
      });
      onPaired(config);
      setSuccessMsg(`Đã lưu cấu hình ghép đôi với ${config.pcName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Thông tin ghép đôi chưa đúng');
    }
  };

  return (
    <div className="space-y-4">
      {pairedPc && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <Laptop className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-100">
                  {pairedPc.pcName}
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  {pairedPc.pcDeviceId}
                </div>
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                connectionState === 'online'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : connectionState === 'revoked'
                    ? 'bg-rose-500/20 text-rose-300'
                    : 'bg-amber-500/20 text-amber-300'
              }`}
            >
              {connectionState === 'online'
                ? 'P2P Online'
                : connectionState === 'revoked'
                  ? 'Đã bị thu hồi'
                  : 'PC Offline'}
            </span>
          </div>

          {connectionState === 'revoked' && (
            <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              Thiết bị đã bị thu hồi quyền trên PC ({revokedReason ?? 'AUTH_REVOKED'}). Vui
              lòng quét lại QR mới từ PC Web GUI.
            </div>
          )}

          <div className="mt-3 space-y-1 rounded-xl bg-slate-950/60 p-2.5 font-mono text-[10px] text-slate-400">
            <div>Mobile ID: {pairedPc.mobileDeviceId}</div>
            <div className="truncate">Signaling: {pairedPc.signalingUrl}</div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onReconnect}
              className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500/15 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Kết nối lại P2P
            </button>
            <button
              type="button"
              onClick={onUnpair}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20"
            >
              <Unlink className="h-3.5 w-3.5" />
              Hủy ghép đôi
            </button>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-950/80 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('qr');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'qr'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <QrCode className="h-3.5 w-3.5" />
            Quét / Dán QR
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('manual');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'manual'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            Nhập mã 8 số
          </button>
        </div>

        <div className="mt-3">
          <label className="block text-[11px] font-medium text-slate-400">
            Tên thiết bị này
          </label>
          <input
            type="text"
            value={mobileName}
            onChange={(e) => setMobileName(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
          />
        </div>

        {mode === 'qr' ? (
          <form onSubmit={handleQrSubmit} className="mt-3 space-y-3">
            {scanningQr ? (
              <div className="relative overflow-hidden rounded-xl border border-emerald-500/40 bg-black">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="h-52 w-full object-cover"
                />
                <button
                  type="button"
                  onClick={stopQrCamera}
                  className="absolute right-2 top-2 flex items-center gap-1 rounded-lg bg-black/75 px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  <X className="h-3.5 w-3.5" />
                  Dừng quét
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void startQrCamera()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 py-2.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25"
              >
                <Camera className="h-4 w-4" />
                Mở Camera quét QR trực tiếp
              </button>
            )}

            <div>
              <label className="block text-[11px] font-medium text-slate-400">
                Hoặc dán nội dung QR JSON từ PC Web GUI (127.0.0.1:8787)
              </label>
              <textarea
                rows={4}
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder='{"v":1,"pcDeviceId":"INK-...","pairingCode":"8492-3175",...}'
                className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-xl bg-emerald-500 py-3 text-xs font-semibold text-slate-950 transition active:scale-[0.985] hover:bg-emerald-400"
            >
              Xác thực & Ghép đôi QR
            </button>
          </form>
        ) : (
          <form onSubmit={handleManualSubmit} className="mt-3 space-y-2.5">
            <input
              type="text"
              required
              value={pcDeviceId}
              onChange={(e) => setPcDeviceId(e.target.value)}
              placeholder="PC Device ID (vd: INK-7F4A-9B2C-E108)"
              className="w-full rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                value={pairingCode}
                onChange={(e) => setPairingCode(e.target.value)}
                placeholder="Mã 8 số (8492-3175)"
                className="w-full rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
              />
              <input
                type="text"
                value={pcName}
                onChange={(e) => setPcName(e.target.value)}
                placeholder="Tên PC"
                className="w-full rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
              />
            </div>
            <input
              type="text"
              required
              value={signalingUrl}
              onChange={(e) => setSignalingUrl(e.target.value)}
              placeholder="Signaling URL (wss://...)"
              className="w-full rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
            />
            <input
              type="password"
              required
              value={pairingSecret}
              onChange={(e) => setPairingSecret(e.target.value)}
              placeholder="Pairing Secret (32+ ký tự từ PC)"
              className="w-full rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
            />
            <button
              type="submit"
              className="w-full rounded-xl bg-emerald-500 py-3 text-xs font-semibold text-slate-950 transition active:scale-[0.985] hover:bg-emerald-400"
            >
              Ghép đôi thủ công
            </button>
          </form>
        )}

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {successMsg && (
          <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {successMsg}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5 rounded-2xl border border-slate-800/70 bg-slate-900/40 px-3.5 py-3 text-[11px] text-slate-400">
        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
        <span>
          <strong className="text-slate-200">Zero API Keys & DTLS E2EE:</strong> Ảnh truyền
          thẳng WebRTC về PC; khóa OCR chỉ nằm trên PC.
        </span>
      </div>
    </div>
  );
};
