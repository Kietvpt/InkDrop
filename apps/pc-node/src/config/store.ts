import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  type DeviceIdentity,
  type FolderStreamPublic,
  type NotePipelineStatus,
  type OcrMode,
  type PairingQrPayload,
  constantTimeEqual,
  createPairingQrPayload,
  generateDeviceId,
  isPairingExpired,
  randomBase64Url,
  sanitizeIdSegment,
} from '@inkdrop/protocol';

export interface FolderStreamConfig extends FolderStreamPublic {
  targetPath: string;
  agentWorkspacePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PairedDeviceRecord {
  mobileDeviceId: string;
  mobileName: string;
  deviceToken: string;
  pairedAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
}

export type PublicPairedDevice = Omit<PairedDeviceRecord, 'deviceToken'>;

export interface RecentNoteEntry {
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
  status: NotePipelineStatus;
}

export type AgentTriggerMode = 'plan-only' | 'inbox-only';

export interface PcNodeSettings {
  geminiApiKey?: string;
  geminiModel: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  agentTriggerMode: AgentTriggerMode;
  agentCliCommand?: string;
  windowsToastEnabled: boolean;
}

/**
 * Red Line #4: Safe public settings projection — NEVER contains plaintext geminiApiKey.
 */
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

export interface UpdatePcNodeSettingsInput {
  geminiApiKey?: string;
  clearGeminiApiKey?: boolean;
  geminiModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  agentTriggerMode?: AgentTriggerMode;
  agentCliCommand?: string;
  windowsToastEnabled?: boolean;
}

const DEFAULT_SETTINGS: PcNodeSettings = {
  geminiModel: 'gemini-2.5-flash',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5vl:3b',
  agentTriggerMode: 'plan-only',
  windowsToastEnabled: true,
};

function defaultDataDir(): string {
  const envDir = process.env['INKDROP_DATA_DIR'];
  if (envDir && envDir.trim().length > 0) {
    return path.resolve(envDir);
  }
  const appData = process.env['APPDATA'];
  if (appData && appData.trim().length > 0) {
    return path.join(appData, 'InkDrop');
  }
  return path.join(os.homedir(), '.inkdrop');
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(filePath)}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonOrDefault<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function slugifyStreamId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base.length > 0 ? base : `stream-${crypto.randomBytes(3).toString('hex')}`;
}

export class PcNodeStore {
  public readonly dataDir: string;
  private readonly identityPath: string;
  private readonly streamsPath: string;
  private readonly devicesPath: string;
  private readonly recentNotesPath: string;
  private readonly settingsPath: string;
  private activePairing: PairingQrPayload | null = null;

  constructor(dataDir?: string) {
    this.dataDir = path.resolve(dataDir ?? defaultDataDir());
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.identityPath = path.join(this.dataDir, 'identity.json');
    this.streamsPath = path.join(this.dataDir, 'streams.json');
    this.devicesPath = path.join(this.dataDir, 'paired-devices.json');
    this.recentNotesPath = path.join(this.dataDir, 'recent-notes.json');
    this.settingsPath = path.join(this.dataDir, 'settings.json');
  }

  getIdentity(): DeviceIdentity {
    const existing = readJsonOrDefault<DeviceIdentity | null>(this.identityPath, null);
    if (existing && existing.deviceId && existing.deviceName) {
      return existing;
    }
    const created: DeviceIdentity = {
      deviceId: generateDeviceId(),
      deviceName: os.hostname() || 'InkDrop-PC',
      createdAt: new Date().toISOString(),
    };
    atomicWriteJson(this.identityPath, created);
    return created;
  }

  listStreams(): FolderStreamConfig[] {
    return readJsonOrDefault<FolderStreamConfig[]>(this.streamsPath, []);
  }

  /**
   * Public P2P projection of Folder Streams.
   * Security Red Line #3 / AC-04: NEVER includes local filesystem paths (`targetPath`, `agentWorkspacePath`).
   */
  listPublicStreams(): FolderStreamPublic[] {
    return this.listStreams().map((s) => ({
      id: s.id,
      name: s.name,
      icon: s.icon,
      color: s.color,
      ocrMode: s.ocrMode,
      agentTriggerEnabled: s.agentTriggerEnabled,
    }));
  }

  getStream(id: string): FolderStreamConfig | undefined {
    return this.listStreams().find((s) => s.id === id);
  }

  createStream(input: {
    id?: string;
    name: string;
    targetPath: string;
    icon?: string;
    color?: string;
    ocrMode?: OcrMode;
    agentTriggerEnabled?: boolean;
    agentWorkspacePath?: string;
  }): FolderStreamConfig {
    const name = input.name.trim();
    if (!name) {
      throw new Error('Stream name is required');
    }
    const targetPath = path.resolve(input.targetPath.trim());
    if (!input.targetPath.trim()) {
      throw new Error('Stream targetPath is required');
    }

    const rawId = input.id?.trim() ? input.id.trim() : slugifyStreamId(name);
    const id = sanitizeIdSegment(rawId);

    const streams = this.listStreams();
    if (streams.some((s) => s.id === id)) {
      throw new Error(`Folder stream with id "${id}" already exists`);
    }

    const now = new Date().toISOString();
    const created: FolderStreamConfig = {
      id,
      name,
      targetPath,
      icon: input.icon?.trim() || 'folder',
      color: input.color?.trim() || '#0ea5e9',
      ocrMode: input.ocrMode ?? 'off',
      agentTriggerEnabled: Boolean(input.agentTriggerEnabled ?? false),
      ...(input.agentWorkspacePath?.trim()
        ? { agentWorkspacePath: path.resolve(input.agentWorkspacePath.trim()) }
        : {}),
      createdAt: now,
      updatedAt: now,
    };

    streams.push(created);
    atomicWriteJson(this.streamsPath, streams);
    return created;
  }

  updateStream(
    id: string,
    patch: Partial<Omit<FolderStreamConfig, 'id' | 'createdAt'>>,
  ): FolderStreamConfig {
    const streams = this.listStreams();
    const idx = streams.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error(`Folder stream "${id}" not found`);
    }
    const current = streams[idx]!;
    const updated: FolderStreamConfig = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.targetPath !== undefined ? { targetPath: path.resolve(patch.targetPath.trim()) } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.ocrMode !== undefined ? { ocrMode: patch.ocrMode } : {}),
      ...(patch.agentTriggerEnabled !== undefined
        ? { agentTriggerEnabled: Boolean(patch.agentTriggerEnabled) }
        : {}),
      ...(patch.agentWorkspacePath !== undefined
        ? {
            agentWorkspacePath: patch.agentWorkspacePath.trim()
              ? path.resolve(patch.agentWorkspacePath.trim())
              : undefined,
          }
        : {}),
      updatedAt: new Date().toISOString(),
    };

    streams[idx] = updated;
    atomicWriteJson(this.streamsPath, streams);
    return updated;
  }

  deleteStream(id: string): boolean {
    const streams = this.listStreams();
    const next = streams.filter((s) => s.id !== id);
    if (next.length === streams.length) {
      return false;
    }
    atomicWriteJson(this.streamsPath, next);
    return true;
  }

  createPairingSession(signalingUrl: string, ttlMs?: number): PairingQrPayload {
    const identity = this.getIdentity();
    this.activePairing = createPairingQrPayload({
      pcDeviceId: identity.deviceId,
      pcName: identity.deviceName,
      signalingUrl,
      ttlMs,
    });
    return this.activePairing;
  }

  getActivePairingSession(signalingUrl?: string): PairingQrPayload | null {
    if (this.activePairing && !isPairingExpired(this.activePairing)) {
      return this.activePairing;
    }
    if (signalingUrl) {
      return this.createPairingSession(signalingUrl);
    }
    return null;
  }

  completePairing(input: {
    pairingCode: string;
    pairingSecret?: string;
    mobileDeviceId: string;
    mobileName: string;
    nowMs?: number;
  }): { device: PublicPairedDevice; deviceToken: string } {
    if (!this.activePairing) {
      throw new Error('No active pairing session');
    }
    if (isPairingExpired(this.activePairing, input.nowMs)) {
      this.activePairing = null;
      throw new Error('Pairing session has expired');
    }
    if (!constantTimeEqual(this.activePairing.pairingCode, input.pairingCode.trim())) {
      throw new Error('Invalid pairing code');
    }
    if (
      input.pairingSecret !== undefined &&
      !constantTimeEqual(this.activePairing.pairingSecret, input.pairingSecret)
    ) {
      throw new Error('Invalid pairing secret');
    }

    const mobileDeviceId = sanitizeIdSegment(input.mobileDeviceId.trim());
    const mobileName = input.mobileName.trim() || 'Mobile Device';
    const deviceToken = randomBase64Url(32);
    const now = new Date(input.nowMs ?? Date.now()).toISOString();

    const devices = this.readAllDeviceRecords();
    const existingIdx = devices.findIndex((d) => d.mobileDeviceId === mobileDeviceId);
    const record: PairedDeviceRecord = {
      mobileDeviceId,
      mobileName,
      deviceToken,
      pairedAt: now,
      lastSeenAt: now,
    };

    if (existingIdx >= 0) {
      devices[existingIdx] = record;
    } else {
      devices.push(record);
    }
    atomicWriteJson(this.devicesPath, devices);

    // One-time pairing secret consumed; clear session
    this.activePairing = null;

    const { deviceToken: _hidden, ...publicDevice } = record;
    return { device: publicDevice, deviceToken };
  }

  private readAllDeviceRecords(): PairedDeviceRecord[] {
    return readJsonOrDefault<PairedDeviceRecord[]>(this.devicesPath, []);
  }

  listDevices(): PublicPairedDevice[] {
    return this.readAllDeviceRecords().map(({ deviceToken: _hidden, ...rest }) => rest);
  }

  getDeviceRecord(mobileDeviceId: string): PairedDeviceRecord | undefined {
    return this.readAllDeviceRecords().find((d) => d.mobileDeviceId === mobileDeviceId);
  }

  touchDeviceLastSeen(mobileDeviceId: string, nowIso: string = new Date().toISOString()): void {
    const devices = this.readAllDeviceRecords();
    const target = devices.find((d) => d.mobileDeviceId === mobileDeviceId);
    if (!target) return;
    target.lastSeenAt = nowIso;
    atomicWriteJson(this.devicesPath, devices);
  }

  revokeDevice(mobileDeviceId: string): boolean {
    const devices = this.readAllDeviceRecords();
    const target = devices.find((d) => d.mobileDeviceId === mobileDeviceId);
    if (!target) {
      return false;
    }
    target.revokedAt = new Date().toISOString();
    atomicWriteJson(this.devicesPath, devices);
    return true;
  }

  listRecentNotes(limit = 50): RecentNoteEntry[] {
    const notes = readJsonOrDefault<RecentNoteEntry[]>(this.recentNotesPath, []);
    return notes.slice(0, limit);
  }

  recordRecentNote(entry: RecentNoteEntry): void {
    const notes = readJsonOrDefault<RecentNoteEntry[]>(this.recentNotesPath, []);
    notes.unshift(entry);
    atomicWriteJson(this.recentNotesPath, notes.slice(0, 200));
  }

  updateRecentNoteStatus(noteId: string, status: NotePipelineStatus): void {
    const notes = readJsonOrDefault<RecentNoteEntry[]>(this.recentNotesPath, []);
    const target = notes.find((n) => n.noteId === noteId);
    if (!target) return;
    target.status = status;
    atomicWriteJson(this.recentNotesPath, notes);
  }

  getSettings(): PcNodeSettings {
    const stored = readJsonOrDefault<Partial<PcNodeSettings>>(this.settingsPath, {});
    const envGeminiKey = process.env['GEMINI_API_KEY']?.trim();
    const apiKey = stored.geminiApiKey?.trim() || envGeminiKey || undefined;
    const cliCmd = stored.agentCliCommand?.trim() || undefined;
    return {
      ...(apiKey ? { geminiApiKey: apiKey } : {}),
      geminiModel: stored.geminiModel?.trim() || DEFAULT_SETTINGS.geminiModel,
      ollamaBaseUrl: stored.ollamaBaseUrl?.trim() || DEFAULT_SETTINGS.ollamaBaseUrl,
      ollamaModel: stored.ollamaModel?.trim() || DEFAULT_SETTINGS.ollamaModel,
      agentTriggerMode:
        stored.agentTriggerMode === 'inbox-only' ? 'inbox-only' : 'plan-only',
      ...(cliCmd ? { agentCliCommand: cliCmd } : {}),
      windowsToastEnabled:
        typeof stored.windowsToastEnabled === 'boolean'
          ? stored.windowsToastEnabled
          : DEFAULT_SETTINGS.windowsToastEnabled,
    };
  }

  getPublicSettings(): PublicPcNodeSettings {
    const full = this.getSettings();
    const hasKey = Boolean(full.geminiApiKey && full.geminiApiKey.length > 0);
    const hint =
      hasKey && full.geminiApiKey
        ? `••••${full.geminiApiKey.slice(-4)}`
        : undefined;
    return {
      geminiApiKeyConfigured: hasKey,
      ...(hint ? { geminiApiKeyHint: hint } : {}),
      geminiModel: full.geminiModel,
      ollamaBaseUrl: full.ollamaBaseUrl,
      ollamaModel: full.ollamaModel,
      agentTriggerMode: full.agentTriggerMode,
      ...(full.agentCliCommand ? { agentCliCommand: full.agentCliCommand } : {}),
      windowsToastEnabled: full.windowsToastEnabled,
    };
  }

  updateSettings(patch: UpdatePcNodeSettingsInput): PublicPcNodeSettings {
    const current = this.getSettings();
    const next: PcNodeSettings = { ...current };

    if (patch.clearGeminiApiKey) {
      delete next.geminiApiKey;
    } else if (typeof patch.geminiApiKey === 'string' && patch.geminiApiKey.trim()) {
      next.geminiApiKey = patch.geminiApiKey.trim();
    }

    if (typeof patch.geminiModel === 'string' && patch.geminiModel.trim()) {
      next.geminiModel = patch.geminiModel.trim();
    }

    if (typeof patch.ollamaBaseUrl === 'string' && patch.ollamaBaseUrl.trim()) {
      const candidate = patch.ollamaBaseUrl.trim().replace(/\/+$/, '');
      let parsed: URL;
      try {
        parsed = new URL(candidate);
      } catch {
        throw new Error('Invalid ollamaBaseUrl format');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('ollamaBaseUrl must use http or https');
      }
      next.ollamaBaseUrl = candidate;
    }

    if (typeof patch.ollamaModel === 'string' && patch.ollamaModel.trim()) {
      next.ollamaModel = patch.ollamaModel.trim();
    }

    if (patch.agentTriggerMode !== undefined) {
      if (
        patch.agentTriggerMode !== 'plan-only' &&
        patch.agentTriggerMode !== 'inbox-only'
      ) {
        throw new Error('agentTriggerMode must be "plan-only" or "inbox-only"');
      }
      next.agentTriggerMode = patch.agentTriggerMode;
    }

    if (patch.agentCliCommand !== undefined) {
      const trimmed = patch.agentCliCommand.trim();
      if (trimmed) {
        if (/[;&|`$<>]/.test(trimmed)) {
          throw new Error('Unsafe shell characters rejected in agentCliCommand');
        }
        next.agentCliCommand = trimmed;
      } else {
        delete next.agentCliCommand;
      }
    }

    if (typeof patch.windowsToastEnabled === 'boolean') {
      next.windowsToastEnabled = patch.windowsToastEnabled;
    }

    atomicWriteJson(this.settingsPath, next);
    return this.getPublicSettings();
  }
}
