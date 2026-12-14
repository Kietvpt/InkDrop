import React, { useEffect, useState, useCallback } from 'react';
import {
  FolderPlus,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Pencil,
  Copy,
  Check,
  Clock,
  FileImage,
  Bot,
  Sparkles,
  X,
  Lock,
  Settings,
  Sun,
  Moon,
  FolderSearch,
} from 'lucide-react';
import {
  fetchStatus,
  refreshPairing,
  createStream,
  updateStream,
  deleteStream,
  revokeDevice,
  pickFolder,
  type FolderStream,
  type NodeStatusPayload,
  type OcrMode,
  type PairedDevice,
  type PairingResponse,
  type PublicPcNodeSettings,
  type RecentNote,
} from './api';
import {
  SettingsModal,
  type SettingsTab,
  type ThemePreference,
} from './SettingsModal';

const STREAM_COLORS = ['#1D4ED8', '#0F766E', '#B45309', '#7C3AED', '#BE123C', '#334155'];

const OCR_LABELS: Record<OcrMode, string> = {
  off: 'Tắt OCR (Lưu ảnh gốc)',
  gemini: 'Gemini 2.5 Flash',
  'ollama-local': 'Ollama Local (Vintern / Qwen2.5-VL)',
};

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

function getRemainingSeconds(expiresAt?: string): number {
  if (!expiresAt) return 0;
  const diff = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
  return Math.max(0, diff);
}

interface StreamFormState {
  editingId: string | null;
  name: string;
  targetPath: string;
  color: string;
  ocrMode: OcrMode;
  agentTriggerEnabled: boolean;
  agentWorkspacePath: string;
}

const EMPTY_FORM: StreamFormState = {
  editingId: null,
  name: '',
  targetPath: '',
  color: STREAM_COLORS[0]!,
  ocrMode: 'off',
  agentTriggerEnabled: false,
  agentWorkspacePath: '',
};

const THEME_STORAGE_KEY = 'inkdrop.gui.theme.v1';

function loadInitialTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'light';
}

export function App() {
  const [status, setStatus] = useState<NodeStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [refreshingQr, setRefreshingQr] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<StreamFormState>(EMPTY_FORM);
  const [savingForm, setSavingForm] = useState(false);
  const [pickingField, setPickingField] = useState<'target' | 'workspace' | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('ocr');
  const [theme, setTheme] = useState<ThemePreference>(() => loadInitialTheme());

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', isDark);
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const data = await fetchStatus();
      setStatus(data);
      setSecondsLeft(getRemainingSeconds(data.activePairing.payload.expiresAt));
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Lỗi kết nối PC Node');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Live loopback WebSocket events
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { event: string; payload: unknown };
        setStatus((prev) => {
          if (!prev) return prev;
          if (msg.event === 'streams_updated') {
            return { ...prev, streams: msg.payload as FolderStream[] };
          }
          if (msg.event === 'devices_updated') {
            return { ...prev, devices: msg.payload as PairedDevice[] };
          }
          if (msg.event === 'pairing_updated') {
            const p = msg.payload as PairingResponse;
            setSecondsLeft(getRemainingSeconds(p.payload.expiresAt));
            return { ...prev, activePairing: p };
          }
          if (msg.event === 'notes_updated') {
            return { ...prev, recentNotes: msg.payload as RecentNote[] };
          }
          if (msg.event === 'settings_updated') {
            return { ...prev, settings: msg.payload as PublicPcNodeSettings };
          }
          return prev;
        });
      } catch {
        // Ignore malformed event
      }
    };
    return () => ws.close();
  }, []);

  // Countdown timer for pairing code TTL
  useEffect(() => {
    if (!status?.activePairing.payload.expiresAt) return;
    const timer = setInterval(() => {
      setSecondsLeft(getRemainingSeconds(status.activePairing.payload.expiresAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [status?.activePairing.payload.expiresAt]);

  async function handleCopyDeviceId() {
    if (!status) return;
    try {
      await navigator.clipboard.writeText(status.identity.deviceId);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      notify(`Device ID: ${status.identity.deviceId}`);
    }
  }

  async function handleRefreshPairing() {
    if (!status) return;
    setRefreshingQr(true);
    try {
      const updated = await refreshPairing(status.csrfToken);
      setStatus((prev) => (prev ? { ...prev, activePairing: updated } : prev));
      setSecondsLeft(getRemainingSeconds(updated.payload.expiresAt));
      notify('Đã tạo mã QR & mã ghép đôi mới (hiệu lực 5 phút)');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Không thể làm mới QR');
    } finally {
      setRefreshingQr(false);
    }
  }

  function openCreateStream() {
    setForm(EMPTY_FORM);
    setShowForm(true);
  }

  function openEditStream(stream: FolderStream) {
    setForm({
      editingId: stream.id,
      name: stream.name,
      targetPath: stream.targetPath,
      color: stream.color,
      ocrMode: stream.ocrMode,
      agentTriggerEnabled: stream.agentTriggerEnabled,
      agentWorkspacePath: stream.agentWorkspacePath ?? '',
    });
    setShowForm(true);
  }

  async function handleSubmitStream(e: React.FormEvent) {
    e.preventDefault();
    if (!status) return;
    setSavingForm(true);
    setErrorBanner(null);
    try {
      if (form.editingId) {
        const updated = await updateStream(status.csrfToken, form.editingId, {
          name: form.name,
          targetPath: form.targetPath,
          color: form.color,
          ocrMode: form.ocrMode,
          agentTriggerEnabled: form.agentTriggerEnabled,
          agentWorkspacePath: form.agentWorkspacePath,
        });
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                streams: prev.streams.map((s) => (s.id === updated.id ? updated : s)),
              }
            : prev,
        );
        notify(`Đã lưu thay đổi luồng "${updated.name}"`);
      } else {
        const created = await createStream(status.csrfToken, {
          name: form.name,
          targetPath: form.targetPath,
          color: form.color,
          ocrMode: form.ocrMode,
          agentTriggerEnabled: form.agentTriggerEnabled,
          agentWorkspacePath: form.agentWorkspacePath || undefined,
        });
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                streams: prev.streams.some((s) => s.id === created.id)
                  ? prev.streams.map((s) => (s.id === created.id ? created : s))
                  : [...prev.streams, created],
              }
            : prev,
        );
        notify(`Đã mở luồng thư mục "${created.name}"`);
      }
      setShowForm(false);
      setForm(EMPTY_FORM);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Không thể lưu luồng thư mục');
    } finally {
      setSavingForm(false);
    }
  }

  async function handleDeleteStream(stream: FolderStream) {
    if (!status) return;
    try {
      await deleteStream(status.csrfToken, stream.id);
      setStatus((prev) =>
        prev ? { ...prev, streams: prev.streams.filter((s) => s.id !== stream.id) } : prev,
      );
      notify(`Đã gỡ luồng "${stream.name}" (thư mục trên đĩa vẫn giữ nguyên)`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Không thể xóa luồng');
    }
  }

  async function handleBrowseFolder(field: 'target' | 'workspace') {
    if (!status) return;
    setPickingField(field);
    setErrorBanner(null);
    try {
      const result = await pickFolder(status.csrfToken, {
        title:
          field === 'target'
            ? 'Chọn thư mục lưu ảnh & Markdown trên PC'
            : 'Chọn thư mục gốc dự án cho Agent',
        initialPath: field === 'target' ? form.targetPath : form.agentWorkspacePath,
      });
      if (!result.cancelled && result.path) {
        if (field === 'target') {
          setForm((f) => ({ ...f, targetPath: result.path! }));
        } else {
          setForm((f) => ({ ...f, agentWorkspacePath: result.path! }));
        }
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Không thể mở hộp thoại chọn thư mục',
      );
    } finally {
      setPickingField(null);
    }
  }

  async function handleRevokeDevice(device: PairedDevice) {
    if (!status) return;
    try {
      await revokeDevice(status.csrfToken, device.mobileDeviceId);
      await loadAll();
      notify(`Đã thu hồi quyền truy cập của ${device.mobileName}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Không thể thu hồi thiết bị');
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FB] dark:bg-slate-950 text-[#526077] dark:text-slate-400">
        <div className="flex items-center gap-3 text-sm font-medium">
          <RefreshCw className="w-4 h-4 animate-spin text-[#1D4ED8] dark:text-sky-400" />
          <span>Đang kết nối InkDrop PC Node…</span>
        </div>
      </div>
    );
  }

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const ss = String(secondsLeft % 60).padStart(2, '0');

  return (
    <div className="min-h-screen bg-[#F8F9FB] dark:bg-slate-950 text-[#121826] dark:text-slate-100 transition-colors">
      {/* Top Operational Header */}
      <header className="sticky top-0 z-20 bg-white dark:bg-slate-900 border-b border-[#E2E8F0] dark:border-slate-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#1D4ED8] flex items-center justify-center shrink-0">
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-white" fill="currentColor" aria-hidden="true">
                <path d="M12 3C8.8 8.8 6.5 12.1 6.5 15.5a5.5 5.5 0 0 0 11 0C17.5 12.1 15.2 8.8 12 3Z" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-[15px] font-semibold tracking-tight text-[#121826] dark:text-slate-100 truncate">
                  InkDrop
                </h1>
                <span className="text-xs text-[#526077] dark:text-slate-400 hidden sm:inline truncate">
                  {status?.identity.deviceName}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <div
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 text-xs text-[#334155] dark:text-slate-300"
              title="Chỉ lắng nghe nội bộ trên chính máy PC này (Red Line #1)"
            >
              <Lock className="w-3.5 h-3.5 text-[#0F766E] dark:text-emerald-400" />
              <span className="font-mono">{status ? `${status.host}:${status.port}` : '127.0.0.1:8787'}</span>
            </div>

            <div className="flex items-center gap-1.5 text-xs text-[#526077] dark:text-slate-400">
              <span
                className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-[#0F766E] dark:bg-emerald-400' : 'bg-amber-500'}`}
                aria-hidden="true"
              />
              <span className="hidden lg:inline">{wsConnected ? 'Sẵn sàng P2P' : 'Đang nối lại'}</span>
            </div>

            {/* Quick Light/Dark Toggle */}
            <button
              type="button"
              data-testid="navbar-theme-toggle"
              onClick={() => setTheme((curr) => (curr === 'dark' ? 'light' : 'dark'))}
              title={theme === 'dark' ? 'Chuyển sang Light Mode' : 'Chuyển sang Dark Mode'}
              aria-label="Đổi chế độ Sáng/Tối"
              className="p-2 rounded-md border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#526077] dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
            >
              {theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
            </button>

            {/* Navbar Settings Button (OCR / Agent / Appearance) */}
            <button
              type="button"
              data-testid="navbar-settings-button"
              onClick={() => {
                setSettingsTab('ocr');
                setSettingsOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-[#121826] dark:text-slate-100 text-xs font-medium transition-colors"
            >
              <Settings className="w-3.5 h-3.5 text-[#526077] dark:text-slate-300" />
              <span className="hidden sm:inline">Cài đặt</span>
            </button>

            <button
              type="button"
              onClick={openCreateStream}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/40"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Thêm luồng thư mục</span>
            </button>
          </div>
        </div>
      </header>

      {/* Banners */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-4 space-y-2">
        {errorBanner && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-rose-900 text-sm"
          >
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="p-1 text-rose-700 hover:text-rose-950"
              aria-label="Đóng thông báo lỗi"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {toast && (
          <div
            role="status"
            className="flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#0F766E] text-white text-xs font-medium shadow-sm"
          >
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>{toast}</span>
          </div>
        )}
      </div>

      {/* Main Two-Column Syncthing-Style Workspace */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (7 cols): Folder Streams + Recent Notes */}
        <section className="lg:col-span-7 space-y-6">
          {/* Folder Streams Panel */}
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
                  Luồng thư mục ({status?.streams.length ?? 0})
                </h2>
                <p className="text-xs text-[#526077] dark:text-slate-400 mt-0.5">
                  Ánh xạ thư mục trên điện thoại vào dự án PC. Đường dẫn ổ đĩa chỉ giữ cục bộ.
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateStream}
                className="text-xs font-medium text-[#1D4ED8] dark:text-sky-400 hover:text-[#1E40AF] px-2.5 py-1 rounded hover:bg-blue-50 dark:hover:bg-sky-500/10 transition-colors"
              >
                + Mở luồng mới
              </button>
            </div>

            {/* Inline Create/Edit Stream Form */}
            {showForm && (
              <form
                onSubmit={handleSubmitStream}
                className="p-4 bg-[#F8FAFC] dark:bg-slate-950/60 border-b border-[#E2E8F0] dark:border-slate-800 space-y-3.5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#121826] dark:text-slate-100">
                    {form.editingId ? 'Chỉnh sửa luồng thư mục' : 'Tạo luồng thư mục mới'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowForm(false)}
                    className="p-1 text-[#526077] dark:text-slate-400 hover:text-[#121826] dark:hover:text-slate-100"
                    aria-label="Đóng biểu mẫu"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="stream-name" className="block text-xs font-medium text-[#334155] dark:text-slate-300 mb-1">
                      Tên dự án hiển thị trên điện thoại
                    </label>
                    <input
                      id="stream-name"
                      type="text"
                      required
                      placeholder="Ví dụ: UIPorge"
                      value={form.name}
                      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                      className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-[#CBD5E1] dark:border-slate-700 rounded-md text-[#121826] dark:text-slate-100 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20"
                    />
                  </div>

                  <div>
                    <label htmlFor="stream-ocr" className="block text-xs font-medium text-[#334155] dark:text-slate-300 mb-1">
                      Bộ chuyển Ảnh sang Markdown (OCR)
                    </label>
                    <select
                      id="stream-ocr"
                      value={form.ocrMode}
                      onChange={(e) => setForm((f) => ({ ...f, ocrMode: e.target.value as OcrMode }))}
                      className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-[#CBD5E1] dark:border-slate-700 rounded-md text-[#121826] dark:text-slate-100 focus:outline-none focus:border-[#1D4ED8]"
                    >
                      <option value="off">Tắt OCR (Lưu ảnh gốc)</option>
                      <option value="gemini">Gemini 2.5 Flash (API Key trên PC)</option>
                      <option value="ollama-local">Ollama Local (GLM-OCR / Qwen2.5-VL)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="stream-target" className="block text-xs font-medium text-[#334155] dark:text-slate-300 mb-1">
                    Thư mục đích trên PC (chọn trực tiếp hoặc nhập đường dẫn tay)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="stream-target"
                      type="text"
                      required
                      placeholder="Ví dụ: D:\I2FLabs\UIPorge\.inkdrop"
                      value={form.targetPath}
                      onChange={(e) => setForm((f) => ({ ...f, targetPath: e.target.value }))}
                      className="flex-1 min-w-0 px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-[#CBD5E1] dark:border-slate-700 rounded-md text-[#121826] dark:text-slate-100 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20"
                    />
                    <button
                      type="button"
                      data-testid="browse-target-folder"
                      disabled={pickingField !== null}
                      onClick={() => void handleBrowseFolder('target')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-medium text-[#121826] dark:text-slate-100 shrink-0 disabled:opacity-50"
                    >
                      <FolderSearch className="w-3.5 h-3.5 text-[#1D4ED8] dark:text-sky-400" />
                      <span>{pickingField === 'target' ? 'Đang mở...' : 'Chọn thư mục'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#526077] dark:text-slate-400">Màu nhận diện:</span>
                    {STREAM_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, color: c }))}
                        className={`w-5 h-5 rounded-full border-2 transition-transform ${
                          form.color === c ? 'border-[#121826] dark:border-white scale-110' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: c }}
                        aria-label={`Chọn màu ${c}`}
                      />
                    ))}
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-[#334155] dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.agentTriggerEnabled}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, agentTriggerEnabled: e.target.checked }))
                      }
                      className="rounded border-[#CBD5E1] dark:border-slate-600 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                    />
                    <span>Kích hoạt Agent chế độ An toàn (Plan-Only)</span>
                  </label>
                </div>

                {form.agentTriggerEnabled && (
                  <div>
                    <label htmlFor="stream-ws" className="block text-xs font-medium text-[#334155] dark:text-slate-300 mb-1">
                      Thư mục gốc dự án của Agent (tùy chọn)
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="stream-ws"
                        type="text"
                        placeholder="Ví dụ: D:\I2FLabs\UIPorge"
                        value={form.agentWorkspacePath}
                        onChange={(e) => setForm((f) => ({ ...f, agentWorkspacePath: e.target.value }))}
                        className="flex-1 min-w-0 px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-[#CBD5E1] dark:border-slate-700 rounded-md text-[#121826] dark:text-slate-100 focus:outline-none focus:border-[#1D4ED8]"
                      />
                      <button
                        type="button"
                        data-testid="browse-workspace-folder"
                        disabled={pickingField !== null}
                        onClick={() => void handleBrowseFolder('workspace')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-medium text-[#121826] dark:text-slate-100 shrink-0 disabled:opacity-50"
                      >
                        <FolderSearch className="w-3.5 h-3.5 text-[#1D4ED8] dark:text-sky-400" />
                        <span>{pickingField === 'workspace' ? 'Đang mở...' : 'Chọn thư mục'}</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowForm(false)}
                    className="px-3 py-1.5 text-xs font-medium text-[#526077] hover:text-[#121826]"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={savingForm}
                    className="px-3.5 py-1.5 rounded-md bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-medium disabled:opacity-50"
                  >
                    {savingForm ? 'Đang lưu…' : form.editingId ? 'Lưu thay đổi' : 'Tạo luồng thư mục'}
                  </button>
                </div>
              </form>
            )}

            {/* Streams List */}
            {status && status.streams.length === 0 ? (
              <div className="p-8 text-center">
                <FolderOpen className="w-8 h-8 text-[#94A3B8] mx-auto mb-2.5" />
                <p className="text-sm font-medium text-[#121826] dark:text-slate-100">Chưa mở luồng thư mục nào</p>
                <p className="text-xs text-[#526077] dark:text-slate-400 mt-1 max-w-sm mx-auto">
                  Thêm ít nhất một thư mục dự án trên PC để danh sách tự đồng bộ sang điện thoại khi ghép đôi.
                </p>
                <button
                  type="button"
                  onClick={openCreateStream}
                  className="mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-[#F8FAFC] dark:hover:bg-slate-700 text-xs font-medium text-[#121826] dark:text-slate-100"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-[#1D4ED8] dark:text-sky-400" />
                  <span>Mở luồng thư mục đầu tiên</span>
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                {status?.streams.map((stream) => (
                  <li key={stream.id} className="px-4 py-3.5 hover:bg-[#F8FAFC]/80 dark:hover:bg-slate-800/40 transition-colors">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: stream.color }}
                            aria-hidden="true"
                          />
                          <span className="text-sm font-semibold text-[#121826] dark:text-slate-100 truncate">
                            {stream.name}
                          </span>
                          <span className="text-[11px] font-mono text-[#64748B] dark:text-slate-400 bg-[#F1F5F9] dark:bg-slate-800 px-1.5 py-0.5 rounded">
                            {stream.id}
                          </span>
                        </div>
                        <p className="mt-1 text-xs font-mono text-[#526077] dark:text-slate-400 truncate" title={stream.targetPath}>
                          {stream.targetPath}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EFF6FF] dark:bg-sky-500/15 text-[#1E40AF] dark:text-sky-300">
                            <Sparkles className="w-3 h-3" />
                            {OCR_LABELS[stream.ocrMode]}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded ${
                              stream.agentTriggerEnabled
                                ? 'bg-[#F0FDFA] dark:bg-emerald-500/15 text-[#0F766E] dark:text-emerald-300'
                                : 'bg-[#F1F5F9] dark:bg-slate-800 text-[#64748B] dark:text-slate-400'
                            }`}
                          >
                            <Bot className="w-3 h-3" />
                            {stream.agentTriggerEnabled ? 'Agent: Plan-Only' : 'Agent: Tắt'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditStream(stream)}
                          className="p-1.5 rounded text-[#526077] dark:text-slate-400 hover:text-[#1D4ED8] dark:hover:text-sky-400 hover:bg-blue-50 dark:hover:bg-slate-800"
                          aria-label={`Sửa luồng ${stream.name}`}
                          title="Chỉnh sửa luồng"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteStream(stream)}
                          className="p-1.5 rounded text-[#526077] dark:text-slate-400 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                          aria-label={`Xóa luồng ${stream.name}`}
                          title="Gỡ luồng thư mục"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Recent Notes Feed */}
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-slate-800">
              <h2 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
                Ghi chú nhận gần đây ({status?.recentNotes.length ?? 0})
              </h2>
              <p className="text-xs text-[#526077] dark:text-slate-400 mt-0.5">
                Mỗi ảnh chụp được ghi nguyên tử vào thư mục ngày chụp (YYYY-MM-DD).
              </p>
            </div>

            {status && status.recentNotes.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#526077] dark:text-slate-400">
                <FileImage className="w-7 h-7 text-[#94A3B8] mx-auto mb-2" />
                Chưa có ghi chú nào được đồng bộ về PC trong phiên này.
              </div>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                {status?.recentNotes.map((note) => (
                  <li key={note.noteId} className="px-4 py-3 text-xs flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#121826] dark:text-slate-100">{note.streamName}</span>
                        <span className="font-mono text-[#1D4ED8] dark:text-sky-300 bg-blue-50 dark:bg-sky-500/15 px-1.5 py-0.5 rounded">
                          {note.savedDateFolder}
                        </span>
                        <span className="text-[#64748B] dark:text-slate-400">từ {note.sourceDevice}</span>
                      </div>
                      {note.caption && <p className="text-[#334155] dark:text-slate-300 mt-1">{note.caption}</p>}
                      <p className="font-mono text-[11px] text-[#64748B] dark:text-slate-400 mt-1 truncate">
                        {note.savedFiles.join(', ')}
                      </p>
                    </div>
                    <span className="shrink-0 text-[11px] text-[#0F766E] dark:text-emerald-400 font-medium">
                      {formatShortTime(note.syncedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Right Column (5 cols): QR Pairing Surface + Paired Devices */}
        <aside className="lg:col-span-5 space-y-6">
          {/* Memorable Focal Point: QR & 8-digit Pairing Surface */}
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#1D4ED8] dark:text-sky-400" />
                <h2 className="text-sm font-semibold text-[#121826] dark:text-slate-100">Ghép đôi điện thoại P2P</h2>
              </div>
              <button
                type="button"
                onClick={handleRefreshPairing}
                disabled={refreshingQr}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] dark:text-sky-400 hover:text-[#1E40AF] px-2 py-1 rounded hover:bg-blue-50 dark:hover:bg-sky-500/10 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingQr ? 'animate-spin' : ''}`} />
                <span>Tạo mã mới</span>
              </button>
            </div>

            <div className="p-5">
              <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-center gap-5">
                {/* Crisp Server-Generated SVG QR (always light background for scannability) */}
                <div
                  className="qr-container w-40 h-40 shrink-0 p-2 bg-white border border-[#CBD5E1] dark:border-slate-700 rounded-lg"
                  aria-label="Mã QR ghép đôi InkDrop P2P"
                  dangerouslySetInnerHTML={{
                    __html: status?.activePairing.qrSvg ?? '',
                  }}
                />

                <div className="flex-1 min-w-0 w-full space-y-3">
                  <div>
                    <div className="text-xs text-[#526077] dark:text-slate-400">Mã ghép đôi 8 số</div>
                    <div
                      data-testid="pairing-code"
                      className="mt-1 text-2xl font-mono font-bold tracking-wider text-[#121826] dark:text-slate-100"
                    >
                      {status?.activePairing.payload.pairingCode ?? '----'}
                    </div>
                    <div className="mt-1 inline-flex items-center gap-1 text-xs text-[#526077] dark:text-slate-400">
                      <Clock className="w-3.5 h-3.5 text-[#0F766E] dark:text-emerald-400" />
                      <span>
                        {secondsLeft > 0 ? `Hiệu lực còn ${mm}:${ss}` : 'Mã đã hết hạn — bấm Tạo mã mới'}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-xs text-[#526077] dark:text-slate-400 mb-1">PC Device ID</div>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#F8FAFC] dark:bg-slate-950 border border-[#E2E8F0] dark:border-slate-800">
                      <code className="text-xs font-mono text-[#121826] dark:text-slate-200 truncate">
                        {status?.identity.deviceId}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyDeviceId}
                        className="p-1 text-[#526077] dark:text-slate-400 hover:text-[#1D4ED8] dark:hover:text-sky-400 shrink-0"
                        aria-label="Sao chép Device ID"
                        title="Sao chép Device ID"
                      >
                        {copiedId ? (
                          <Check className="w-3.5 h-3.5 text-[#0F766E] dark:text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <p className="mt-4 text-xs text-[#526077] dark:text-slate-400 leading-relaxed">
                Quét mã QR từ ứng dụng InkDrop Mobile để thiết lập đường hầm WebRTC mã hóa đầu-cuối (DTLS E2EE). Ảnh đi thẳng giữa hai máy, không qua VPS.
              </p>
            </div>
          </div>

          {/* Paired Devices Panel */}
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-slate-800">
              <h2 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
                Thiết bị đã ghép đôi ({status?.devices.length ?? 0})
              </h2>
              <p className="text-xs text-[#526077] dark:text-slate-400 mt-0.5">
                Thu hồi quyền truy cập bất cứ lúc nào chỉ với 1 chạm.
              </p>
            </div>

            {status && status.devices.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#526077] dark:text-slate-400">
                <Smartphone className="w-7 h-7 text-[#94A3B8] mx-auto mb-2" />
                Chưa có điện thoại nào kết nối. Quét mã QR phía trên để ghép đôi.
              </div>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                {status?.devices.map((dev) => {
                  const isRevoked = Boolean(dev.revokedAt);
                  return (
                    <li key={dev.mobileDeviceId} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-[#121826] dark:text-slate-100 truncate">
                            {dev.mobileName}
                          </span>
                          <span
                            className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${
                              isRevoked
                                ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                : 'bg-[#F0FDFA] dark:bg-emerald-500/15 text-[#0F766E] dark:text-emerald-300'
                            }`}
                          >
                            {isRevoked ? 'Đã thu hồi' : 'Đã xác thực'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[#64748B] dark:text-slate-400 mt-0.5">
                          {dev.mobileDeviceId} · Ghép lúc {formatShortTime(dev.pairedAt)}
                        </div>
                      </div>

                      {!isRevoked && (
                        <button
                          type="button"
                          onClick={() => handleRevokeDevice(dev)}
                          className="shrink-0 px-2.5 py-1 rounded border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/15 text-xs font-medium"
                        >
                          Thu hồi
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </main>

      {/* Tabbed Settings Modal (OCR / Agent Trigger / Light-Dark Appearance) */}
      {status && (
        <SettingsModal
          open={settingsOpen}
          initialTab={settingsTab}
          csrfToken={status.csrfToken}
          settings={status.settings}
          theme={theme}
          onThemeChange={setTheme}
          onUpdated={(nextSettings) =>
            setStatus((prev) => (prev ? { ...prev, settings: nextSettings } : prev))
          }
          onNotify={notify}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
