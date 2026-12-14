export type OcrMode = 'off' | 'gemini' | 'ollama-local';

export interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
  createdAt: string;
}

export interface PairingQrPayload {
  v: 1;
  pcDeviceId: string;
  pcName: string;
  signalingUrl: string;
  pairingCode: string;
  pairingSecret: string;
  expiresAt: string;
}

export interface PairingResponse {
  payload: PairingQrPayload;
  qrSvg: string;
}

export interface FolderStream {
  id: string;
  name: string;
  targetPath: string;
  icon: string;
  color: string;
  ocrMode: OcrMode;
  agentTriggerEnabled: boolean;
  agentWorkspacePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PairedDevice {
  mobileDeviceId: string;
  mobileName: string;
  pairedAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
}

export interface RecentNote {
  noteId: string;
  streamId: string;
  streamName: string;
  capturedAt: string;
  syncedAt: string;
  savedDateFolder: string;
  savedFiles: string[];
  sourceDevice: string;
  tags: string[];
  caption?: string;
  status: string;
}

export type AgentTriggerMode = 'plan-only' | 'inbox-only';

export interface PublicPcNodeSettings {
  geminiApiKeyConfigured: boolean;
  geminiApiKeyHint?: string;
  geminiModel: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  agentTriggerMode: AgentTriggerMode;
  agentCliCommand?: string;
  windowsToastEnabled: boolean;
}

export interface OcrCheckResult {
  gemini: { available: boolean; model: string };
  ollama: { available: boolean; baseUrl: string; model: string };
}

export interface NodeStatusPayload {
  identity: DeviceIdentity;
  host: string;
  port: number;
  signalingUrl: string;
  csrfToken: string;
  activePairing: PairingResponse;
  streams: FolderStream[];
  devices: PairedDevice[];
  recentNotes: RecentNote[];
  settings: PublicPcNodeSettings;
}

export async function fetchStatus(): Promise<NodeStatusPayload> {
  const res = await fetch('/api/status', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Không thể tải trạng thái PC Node (HTTP ${res.status})`);
  }
  return (await res.json()) as NodeStatusPayload;
}

export async function refreshPairing(csrfToken: string): Promise<PairingResponse> {
  const res = await fetch('/api/pairing/refresh', {
    method: 'POST',
    headers: { 'x-inkdrop-csrf': csrfToken },
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? 'Không thể làm mới mã ghép đôi');
  }
  return (await res.json()) as PairingResponse;
}

export async function createStream(
  csrfToken: string,
  input: {
    id?: string;
    name: string;
    targetPath: string;
    color: string;
    ocrMode: OcrMode;
    agentTriggerEnabled: boolean;
    agentWorkspacePath?: string;
  },
): Promise<FolderStream> {
  const res = await fetch('/api/streams', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-inkdrop-csrf': csrfToken,
    },
    body: JSON.stringify(input),
  });
  const body = (await res.json()) as { stream?: FolderStream; error?: string };
  if (!res.ok || !body.stream) {
    throw new Error(body.error ?? 'Không thể tạo luồng thư mục');
  }
  return body.stream;
}

export async function updateStream(
  csrfToken: string,
  id: string,
  patch: {
    name: string;
    targetPath: string;
    color: string;
    ocrMode: OcrMode;
    agentTriggerEnabled: boolean;
    agentWorkspacePath?: string;
  },
): Promise<FolderStream> {
  const res = await fetch(`/api/streams/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-inkdrop-csrf': csrfToken,
    },
    body: JSON.stringify(patch),
  });
  const body = (await res.json()) as { stream?: FolderStream; error?: string };
  if (!res.ok || !body.stream) {
    throw new Error(body.error ?? 'Không thể cập nhật luồng thư mục');
  }
  return body.stream;
}

export async function deleteStream(csrfToken: string, id: string): Promise<void> {
  const res = await fetch(`/api/streams/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'x-inkdrop-csrf': csrfToken },
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? 'Không thể xóa luồng thư mục');
  }
}

export async function revokeDevice(csrfToken: string, mobileDeviceId: string): Promise<void> {
  const res = await fetch(`/api/devices/${encodeURIComponent(mobileDeviceId)}/revoke`, {
    method: 'POST',
    headers: { 'x-inkdrop-csrf': csrfToken },
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? 'Không thể thu hồi thiết bị');
  }
}

export async function updateSettings(
  csrfToken: string,
  patch: {
    geminiApiKey?: string;
    clearGeminiApiKey?: boolean;
    geminiModel?: string;
    ollamaBaseUrl?: string;
    ollamaModel?: string;
    agentTriggerMode?: AgentTriggerMode;
    agentCliCommand?: string;
    windowsToastEnabled?: boolean;
  },
): Promise<PublicPcNodeSettings> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-inkdrop-csrf': csrfToken,
    },
    body: JSON.stringify(patch),
  });
  const body = (await res.json()) as { settings?: PublicPcNodeSettings; error?: string };
  if (!res.ok || !body.settings) {
    throw new Error(body.error ?? 'Không thể lưu cài đặt OCR & Agent');
  }
  return body.settings;
}

export async function checkOcrProviders(csrfToken: string): Promise<OcrCheckResult> {
  const res = await fetch('/api/ocr/check', {
    method: 'POST',
    headers: { 'x-inkdrop-csrf': csrfToken },
  });
  const body = (await res.json()) as OcrCheckResult & { error?: string };
  if (!res.ok) {
    throw new Error(body.error ?? 'Không thể kiểm tra nhà cung cấp OCR');
  }
  return body;
}

export async function pickFolder(
  csrfToken: string,
  options: { title?: string; initialPath?: string } = {},
): Promise<{ cancelled: boolean; path?: string }> {
  const res = await fetch('/api/fs/pick-folder', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-inkdrop-csrf': csrfToken,
    },
    body: JSON.stringify(options),
  });
  const body = (await res.json()) as { cancelled?: boolean; path?: string; error?: string };
  if (!res.ok) {
    throw new Error(body.error ?? 'Không thể mở hộp thoại chọn thư mục');
  }
  return {
    cancelled: Boolean(body.cancelled),
    ...(body.path ? { path: body.path } : {}),
  };
}
