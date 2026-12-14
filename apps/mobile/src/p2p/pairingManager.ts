import {
  generateDeviceId,
  isPairingExpired,
  validatePairingQrPayload,
} from '@inkdrop/protocol';

export interface PairedPcConfig {
  pcDeviceId: string;
  pcName: string;
  signalingUrl: string;
  mobileDeviceId: string;
  mobileName: string;
  deviceToken: string;
  pairedAt: string;
  revoked: boolean;
  /** Optional one-time pairingCode present until initial PAIR_OK completes */
  pendingPairingCode?: string;
}

const PAIRING_STORAGE_KEY = 'inkdrop.mobile.pairedPc.v1';
const STREAMS_CACHE_KEY = 'inkdrop.mobile.cachedStreams.v1';

/**
 * Red Line #4: Explicitly allowlist ONLY safe pairing fields so no OCR/Gemini API keys
 * can ever be persisted on Mobile.
 */
export function sanitizePairingForStorage(
  raw: Record<string, unknown>,
): PairedPcConfig {
  const pcDeviceId = typeof raw['pcDeviceId'] === 'string' ? raw['pcDeviceId'].trim() : '';
  const pcName = typeof raw['pcName'] === 'string' ? raw['pcName'].trim() : 'InkDrop PC';
  const signalingUrl = typeof raw['signalingUrl'] === 'string' ? raw['signalingUrl'].trim() : '';
  const mobileDeviceId =
    typeof raw['mobileDeviceId'] === 'string' && raw['mobileDeviceId'].trim()
      ? raw['mobileDeviceId'].trim()
      : generateDeviceId();
  const mobileName =
    typeof raw['mobileName'] === 'string' && raw['mobileName'].trim()
      ? raw['mobileName'].trim()
      : 'InkDrop Mobile';
  const deviceToken = typeof raw['deviceToken'] === 'string' ? raw['deviceToken'].trim() : '';
  const pairedAt =
    typeof raw['pairedAt'] === 'string' && Number.isFinite(Date.parse(raw['pairedAt']))
      ? raw['pairedAt']
      : new Date().toISOString();
  const revoked = Boolean(raw['revoked']);
  const pendingPairingCode =
    typeof raw['pendingPairingCode'] === 'string' &&
    /^\d{4}-\d{4}$/.test(raw['pendingPairingCode'].trim())
      ? raw['pendingPairingCode'].trim()
      : undefined;

  if (!pcDeviceId) throw new Error('pcDeviceId is required');
  if (!signalingUrl) throw new Error('signalingUrl is required');
  if (deviceToken.length < 32) throw new Error('Invalid deviceToken length');

  return {
    pcDeviceId,
    pcName,
    signalingUrl,
    mobileDeviceId,
    mobileName,
    deviceToken,
    pairedAt,
    revoked,
    ...(pendingPairingCode ? { pendingPairingCode } : {}),
  };
}

export function parsePairingQrJson(
  rawJson: string,
  options: { mobileDeviceId?: string; mobileName?: string; nowMs?: number } = {},
): PairedPcConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid QR JSON payload');
  }

  const qr = validatePairingQrPayload(parsed);
  const nowMs = options.nowMs ?? Date.now();
  if (isPairingExpired(qr, nowMs)) {
    throw new Error('Pairing QR code has expired');
  }

  return sanitizePairingForStorage({
    pcDeviceId: qr.pcDeviceId,
    pcName: qr.pcName,
    signalingUrl: qr.signalingUrl,
    mobileDeviceId: options.mobileDeviceId ?? generateDeviceId(),
    mobileName: options.mobileName ?? 'InkDrop Mobile',
    deviceToken: qr.pairingSecret,
    pairedAt: new Date(nowMs).toISOString(),
    revoked: false,
    pendingPairingCode: qr.pairingCode,
  });
}

export function createManualPairingConfig(params: {
  pcDeviceId: string;
  pcName?: string;
  signalingUrl: string;
  pairingCode: string;
  pairingSecret: string;
  mobileDeviceId?: string;
  mobileName?: string;
}): PairedPcConfig {
  const code = params.pairingCode.trim();
  if (!/^\d{4}-\d{4}$/.test(code)) {
    throw new Error('Invalid pairingCode format (expected XXXX-XXXX)');
  }
  const secret = params.pairingSecret.trim();
  if (secret.length < 32) {
    throw new Error('Invalid pairingSecret length');
  }

  return sanitizePairingForStorage({
    pcDeviceId: params.pcDeviceId,
    pcName: params.pcName?.trim() || 'InkDrop PC',
    signalingUrl: params.signalingUrl,
    mobileDeviceId: params.mobileDeviceId ?? generateDeviceId(),
    mobileName: params.mobileName ?? 'InkDrop Mobile',
    deviceToken: secret,
    pairedAt: new Date().toISOString(),
    revoked: false,
    pendingPairingCode: code,
  });
}

function getBrowserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadStoredPairing(): PairedPcConfig | null {
  const storage = getBrowserStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PAIRING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return sanitizePairingForStorage(parsed);
  } catch {
    return null;
  }
}

export function saveStoredPairing(config: PairedPcConfig): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  const clean = sanitizePairingForStorage(config as unknown as Record<string, unknown>);
  storage.setItem(PAIRING_STORAGE_KEY, JSON.stringify(clean));
}

export function clearStoredPairing(): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  storage.removeItem(PAIRING_STORAGE_KEY);
}

export function loadCachedStreamsJson<T>(): T[] {
  const storage = getBrowserStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STREAMS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedStreamsJson<T>(streams: T[]): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  storage.setItem(STREAMS_CACHE_KEY, JSON.stringify(streams));
}
