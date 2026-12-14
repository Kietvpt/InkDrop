import {
  DEFAULT_PAIRING_TTL_MS,
  PROTOCOL_VERSION,
  type PairingQrPayload,
} from './types.js';
import { randomBase64Url, randomBytes, randomBytesHex } from './crypto.js';

export function generateDeviceId(): string {
  const hex = randomBytesHex(6).toUpperCase();
  return `INK-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

export function generatePairingCode(): string {
  const bytes = randomBytes(8);
  let digits = '';
  for (let i = 0; i < 8; i++) {
    digits += ((bytes[i] ?? 0) % 10).toString();
  }
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}`;
}

export function createPairingQrPayload(params: {
  pcDeviceId: string;
  pcName: string;
  signalingUrl: string;
  ttlMs?: number;
  nowMs?: number;
}): PairingQrPayload {
  const nowMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? DEFAULT_PAIRING_TTL_MS;

  if (!params.pcDeviceId.trim()) {
    throw new Error('pcDeviceId is required');
  }
  if (!params.pcName.trim()) {
    throw new Error('pcName is required');
  }
  if (!params.signalingUrl.trim()) {
    throw new Error('signalingUrl is required');
  }

  return {
    v: PROTOCOL_VERSION,
    pcDeviceId: params.pcDeviceId,
    pcName: params.pcName,
    signalingUrl: params.signalingUrl,
    pairingCode: generatePairingCode(),
    pairingSecret: randomBase64Url(32),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
  };
}

export function isPairingExpired(
  payload: Pick<PairingQrPayload, 'expiresAt'>,
  nowMs: number = Date.now(),
): boolean {
  const expiresMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expiresMs)) {
    return true;
  }
  return nowMs > expiresMs;
}

export function validatePairingQrPayload(raw: unknown): PairingQrPayload {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Invalid pairing QR payload: expected object');
  }
  const obj = raw as Record<string, unknown>;
  if (obj['v'] !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported protocol version: ${String(obj['v'])}`);
  }
  const pcDeviceId = obj['pcDeviceId'];
  const pcName = obj['pcName'];
  const signalingUrl = obj['signalingUrl'];
  const pairingCode = obj['pairingCode'];
  const pairingSecret = obj['pairingSecret'];
  const expiresAt = obj['expiresAt'];

  if (
    typeof pcDeviceId !== 'string' ||
    typeof pcName !== 'string' ||
    typeof signalingUrl !== 'string' ||
    typeof pairingCode !== 'string' ||
    typeof pairingSecret !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    throw new Error('Invalid pairing QR payload: missing required string fields');
  }
  if (!/^\d{4}-\d{4}$/.test(pairingCode)) {
    throw new Error('Invalid pairingCode format');
  }
  if (pairingSecret.length < 32) {
    throw new Error('Invalid pairingSecret length');
  }
  if (!Number.isFinite(Date.parse(expiresAt))) {
    throw new Error('Invalid expiresAt timestamp');
  }

  return {
    v: PROTOCOL_VERSION,
    pcDeviceId,
    pcName,
    signalingUrl,
    pairingCode,
    pairingSecret,
    expiresAt,
  };
}
