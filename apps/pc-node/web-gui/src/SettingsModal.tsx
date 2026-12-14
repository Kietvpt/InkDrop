import React, { useEffect, useState } from 'react';
import {
  X,
  Sparkles,
  Bot,
  Sun,
  Moon,
  Monitor,
  KeyRound,
  Trash2,
  Activity,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Settings,
} from 'lucide-react';
import {
  checkOcrProviders,
  updateSettings,
  type AgentTriggerMode,
  type OcrCheckResult,
  type PublicPcNodeSettings,
} from './api';

export type ThemePreference = 'light' | 'dark' | 'system';
export type SettingsTab = 'ocr' | 'agent' | 'appearance';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  csrfToken: string;
  settings: PublicPcNodeSettings;
  theme: ThemePreference;
  onThemeChange: (next: ThemePreference) => void;
  onUpdated: (next: PublicPcNodeSettings) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const OLLAMA_PRESETS = ['glm-ocr', 'qwen2.5vl:3b', 'vintern-1b'];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = 'ocr',
  csrfToken,
  settings,
  theme,
  onThemeChange,
  onUpdated,
  onNotify,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [geminiModel, setGeminiModel] = useState(settings.geminiModel);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(settings.ollamaBaseUrl);
  const [ollamaModel, setOllamaModel] = useState(settings.ollamaModel);
  const [agentTriggerMode, setAgentTriggerMode] = useState<AgentTriggerMode>(
    settings.agentTriggerMode,
  );
  const [agentCliCommand, setAgentCliCommand] = useState(
    settings.agentCliCommand ?? '',
  );
  const [windowsToastEnabled, setWindowsToastEnabled] = useState(
    settings.windowsToastEnabled,
  );

  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<OcrCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setError(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    setGeminiModel(settings.geminiModel);
    setOllamaBaseUrl(settings.ollamaBaseUrl);
    setOllamaModel(settings.ollamaModel);
    setAgentTriggerMode(settings.agentTriggerMode);
    setAgentCliCommand(settings.agentCliCommand ?? '');
    setWindowsToastEnabled(settings.windowsToastEnabled);
  }, [settings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const updated = await updateSettings(csrfToken, {
        ...(geminiKeyInput.trim() ? { geminiApiKey: geminiKeyInput.trim() } : {}),
        geminiModel: geminiModel.trim(),
        ollamaBaseUrl: ollamaBaseUrl.trim(),
        ollamaModel: ollamaModel.trim(),
        agentTriggerMode,
        agentCliCommand: agentCliCommand.trim(),
        windowsToastEnabled,
      });
      setGeminiKeyInput('');
      onUpdated(updated);
      onNotify('Đã lưu cài đặt OCR & Agent Trigger trên PC');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi lưu cấu hình');
    } finally {
      setSaving(false);
    }
  };

  const handleClearGeminiKey = async () => {
    setError(null);
    setSaving(true);
    try {
      const updated = await updateSettings(csrfToken, { clearGeminiApiKey: true });
      setGeminiKeyInput('');
      onUpdated(updated);
      onNotify('Đã xóa Gemini API Key khỏi PC Node');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xóa key');
    } finally {
      setSaving(false);
    }
  };

  const handleCheckOcr = async () => {
    setError(null);
    setChecking(true);
    try {
      const res = await checkOcrProviders(csrfToken);
      setCheckResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể kiểm tra OCR');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Cài đặt InkDrop PC Node"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="settings-modal"
        className="w-full max-w-2xl rounded-xl border border-[#E2E8F0] dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#1D4ED8] dark:text-sky-400" />
            <h2 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
              Cài đặt InkDrop PC Node
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cài đặt"
            className="p-1.5 rounded-md text-[#526077] dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#121826] dark:hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body with Sidebar Tabs */}
        <div className="flex flex-col sm:flex-row flex-1 min-h-0 overflow-hidden">
          {/* Tab Rail */}
          <nav
            aria-label="Danh mục cài đặt"
            className="sm:w-48 shrink-0 border-b sm:border-b-0 sm:border-r border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-950/50 p-2 flex sm:flex-col gap-1"
          >
            <button
              type="button"
              data-testid="settings-tab-ocr"
              onClick={() => setActiveTab('ocr')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition text-left ${
                activeTab === 'ocr'
                  ? 'bg-[#1D4ED8] text-white shadow-sm'
                  : 'text-[#334155] dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>OCR & Model</span>
            </button>

            <button
              type="button"
              data-testid="settings-tab-agent"
              onClick={() => setActiveTab('agent')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition text-left ${
                activeTab === 'agent'
                  ? 'bg-[#1D4ED8] text-white shadow-sm'
                  : 'text-[#334155] dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
              }`}
            >
              <Bot className="w-3.5 h-3.5 shrink-0" />
              <span>Agent Trigger</span>
            </button>

            <button
              type="button"
              data-testid="settings-tab-appearance"
              onClick={() => setActiveTab('appearance')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition text-left ${
                activeTab === 'appearance'
                  ? 'bg-[#1D4ED8] text-white shadow-sm'
                  : 'text-[#334155] dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
              }`}
            >
              {theme === 'dark' ? (
                <Moon className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Sun className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>Giao diện</span>
            </button>
          </nav>

          {/* Tab Content */}
          <div className="flex-1 overflow-y-auto p-5">
            {activeTab === 'appearance' ? (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
                    Chế độ hiển thị (Theme)
                  </h3>
                  <p className="text-xs text-[#526077] dark:text-slate-400 mt-0.5">
                    Chọn giao diện Sáng (Light Mode), Tối (Dark Mode), hoặc đồng bộ theo Windows.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        id: 'light',
                        label: 'Sáng (Light)',
                        desc: 'Nền trắng thanh sạch',
                        icon: Sun,
                      },
                      {
                        id: 'dark',
                        label: 'Tối (Dark)',
                        desc: 'Dịu mắt ban đêm',
                        icon: Moon,
                      },
                      {
                        id: 'system',
                        label: 'Hệ thống',
                        desc: 'Theo cài đặt OS',
                        icon: Monitor,
                      },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`theme-option-${opt.id}`}
                        onClick={() => {
                          onThemeChange(opt.id);
                          onNotify(`Đã chuyển giao diện sang ${opt.label}`);
                        }}
                        className={`flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition ${
                          active
                            ? 'border-[#1D4ED8] bg-blue-50/70 dark:bg-sky-500/15 dark:border-sky-400 ring-1 ring-[#1D4ED8]/30'
                            : 'border-[#E2E8F0] dark:border-slate-800 bg-white dark:bg-slate-950/40 hover:border-[#CBD5E1] dark:hover:border-slate-700'
                        }`}
                      >
                        <div
                          className={`p-2 rounded-lg ${
                            active
                              ? 'bg-[#1D4ED8] text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-[#526077] dark:text-slate-300'
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="text-xs font-semibold text-[#121826] dark:text-slate-100">
                            {opt.label}
                          </div>
                          <div className="text-[11px] text-[#526077] dark:text-slate-400 mt-0.5">
                            {opt.desc}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
                {activeTab === 'ocr' && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
                          Bộ chuyển Ảnh viết tay sang Markdown (OCR)
                        </h3>
                        <p className="text-xs text-[#526077] dark:text-slate-400 mt-0.5">
                          API Key chỉ lưu cục bộ trên PC — tuyệt đối không gửi sang điện thoại.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCheckOcr()}
                        disabled={checking}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] dark:text-sky-400 hover:bg-blue-50 dark:hover:bg-sky-500/10 px-2.5 py-1.5 rounded-md border border-[#E2E8F0] dark:border-slate-700 shrink-0 disabled:opacity-50"
                      >
                        <Activity className={`w-3.5 h-3.5 ${checking ? 'animate-pulse' : ''}`} />
                        <span>{checking ? 'Đang kiểm tra...' : 'Kiểm tra OCR'}</span>
                      </button>
                    </div>

                    {/* Gemini */}
                    <div className="rounded-lg border border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-950/40 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="gemini-api-key-input"
                          className="text-xs font-semibold text-[#121826] dark:text-slate-100 flex items-center gap-1.5"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-[#0F766E] dark:text-emerald-400" />
                          <span>Gemini Vision API Key</span>
                        </label>
                        {settings.geminiApiKeyConfigured && (
                          <span
                            data-testid="gemini-key-badge"
                            className="inline-flex items-center gap-1.5 text-[11px] font-mono bg-[#F0FDFA] dark:bg-emerald-500/15 text-[#0F766E] dark:text-emerald-300 px-2 py-0.5 rounded border border-[#CCFBF1] dark:border-emerald-500/30"
                          >
                            <span>Đã lưu {settings.geminiApiKeyHint}</span>
                            <button
                              type="button"
                              onClick={() => void handleClearGeminiKey()}
                              disabled={saving}
                              title="Xóa Gemini API Key"
                              aria-label="Xóa Gemini API Key"
                              className="text-rose-600 dark:text-rose-400 hover:text-rose-800"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </span>
                        )}
                      </div>
                      <input
                        id="gemini-api-key-input"
                        type="password"
                        autoComplete="off"
                        value={geminiKeyInput}
                        onChange={(e) => setGeminiKeyInput(e.target.value)}
                        placeholder={
                          settings.geminiApiKeyConfigured
                            ? 'Nhập key mới để thay thế (để trống để giữ nguyên)'
                            : 'AIzaSy... (lấy miễn phí tại aistudio.google.com/apikey)'
                        }
                        className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#121826] dark:text-slate-100 focus:outline-none focus:border-[#1D4ED8]"
                      />
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="gemini-model-input"
                          className="text-xs text-[#526077] dark:text-slate-400 shrink-0"
                        >
                          Model Gemini:
                        </label>
                        <input
                          id="gemini-model-input"
                          type="text"
                          value={geminiModel}
                          onChange={(e) => setGeminiModel(e.target.value)}
                          className="flex-1 px-2.5 py-1.5 text-xs font-mono rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#121826] dark:text-slate-100"
                        />
                      </div>
                    </div>

                    {/* Local Ollama */}
                    <div className="rounded-lg border border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-950/40 p-3.5 space-y-2.5">
                      <div className="text-xs font-semibold text-[#121826] dark:text-slate-100">
                        Local Ollama OCR (Tùy chọn — 100% Offline)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          aria-label="Ollama Base URL"
                          type="text"
                          value={ollamaBaseUrl}
                          onChange={(e) => setOllamaBaseUrl(e.target.value)}
                          placeholder="http://127.0.0.1:11434"
                          className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#121826] dark:text-slate-100"
                        />
                        <input
                          aria-label="Ollama Model"
                          type="text"
                          value={ollamaModel}
                          onChange={(e) => setOllamaModel(e.target.value)}
                          placeholder="glm-ocr"
                          className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#121826] dark:text-slate-100"
                        />
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {OLLAMA_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setOllamaModel(preset)}
                            className={`text-[11px] font-mono px-2.5 py-1 rounded border transition ${
                              ollamaModel === preset
                                ? 'bg-blue-50 dark:bg-sky-500/20 border-[#1D4ED8] dark:border-sky-400 text-[#1D4ED8] dark:text-sky-300 font-semibold'
                                : 'bg-white dark:bg-slate-900 border-[#E2E8F0] dark:border-slate-700 text-[#526077] dark:text-slate-400 hover:border-[#CBD5E1]'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    {checkResult && (
                      <div
                        data-testid="ocr-check-result"
                        className="rounded-lg bg-[#F8FAFC] dark:bg-slate-950/60 border border-[#E2E8F0] dark:border-slate-800 p-3 space-y-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[#334155] dark:text-slate-300">
                            Gemini ({checkResult.gemini.model})
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              checkResult.gemini.available
                                ? 'text-[#0F766E] dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {checkResult.gemini.available ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5" />
                            )}
                            {checkResult.gemini.available ? 'Sẵn sàng' : 'Chưa có API Key'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-[#334155] dark:text-slate-300">
                            Ollama ({checkResult.ollama.model})
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              checkResult.ollama.available
                                ? 'text-[#0F766E] dark:text-emerald-400'
                                : 'text-[#64748B] dark:text-slate-400'
                            }`}
                          >
                            {checkResult.ollama.available ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5" />
                            )}
                            {checkResult.ollama.available ? 'Đang chạy' : 'Chưa bật Ollama'}
                          </span>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {activeTab === 'agent' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[#121826] dark:text-slate-100">
                          Kích hoạt AI Agent (Chế độ An toàn)
                        </h3>
                        <p className="text-xs text-[#526077] dark:text-slate-400 mt-0.5">
                          Mặc định chỉ ghi Aevum Inbox và lập Plan chờ Sir duyệt.
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] dark:text-emerald-300 bg-[#F0FDFA] dark:bg-emerald-500/15 px-2.5 py-1 rounded-md border border-[#CCFBF1] dark:border-emerald-500/30 shrink-0">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Không tự sửa code
                      </span>
                    </div>

                    <div className="space-y-2">
                      <label
                        htmlFor="agent-mode-select"
                        className="block text-xs font-medium text-[#334155] dark:text-slate-300"
                      >
                        Chế độ kích hoạt mặc định
                      </label>
                      <select
                        id="agent-mode-select"
                        value={agentTriggerMode}
                        onChange={(e) =>
                          setAgentTriggerMode(e.target.value as AgentTriggerMode)
                        }
                        className="w-full px-3 py-2 text-xs rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-950 text-[#121826] dark:text-slate-100"
                      >
                        <option value="plan-only">
                          Plan-Only (Ghi Aevum Inbox + Gọi Agent lập kế hoạch chờ Sir duyệt)
                        </option>
                        <option value="inbox-only">
                          Inbox-Only (Chỉ ghi phiếu vào .aevum/inkdrop_inbox.json)
                        </option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="agent-cli-input"
                        className="block text-xs font-medium text-[#334155] dark:text-slate-300"
                      >
                        Lệnh CLI Agent tùy chọn (chạy an toàn không qua shell)
                      </label>
                      <input
                        id="agent-cli-input"
                        type="text"
                        value={agentCliCommand}
                        onChange={(e) => setAgentCliCommand(e.target.value)}
                        placeholder="Ví dụ: agy (để trống nếu chỉ dùng Aevum Inbox)"
                        className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-950 text-[#121826] dark:text-slate-100"
                      />
                    </div>

                    <label className="flex items-center gap-2.5 text-xs text-[#334155] dark:text-slate-300 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={windowsToastEnabled}
                        onChange={(e) => setWindowsToastEnabled(e.target.checked)}
                        className="rounded border-[#CBD5E1] dark:border-slate-600 text-[#1D4ED8]"
                      />
                      <span>Hiển thị Windows Toast Notification khi nhận ghi chú mới</span>
                    </label>
                  </div>
                )}

                {error && (
                  <div className="rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {error}
                  </div>
                )}

                <div className="pt-2 flex items-center justify-end gap-2 border-t border-[#E2E8F0] dark:border-slate-800">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-2 rounded-md text-xs font-medium text-[#526077] dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Đóng
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-md bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold transition disabled:opacity-50"
                  >
                    {saving ? 'Đang lưu...' : 'Lưu cài đặt'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
