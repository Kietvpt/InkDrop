import { AUTH_REPLAY_WINDOW_MS } from './types.js';

const encoder = new TextEncoder();

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++] ?? 0;
    const hasB1 = i < bytes.length;
    const b1 = hasB1 ? (bytes[i++] ?? 0) : 0;
    const hasB2 = i < bytes.length;
    const b2 = hasB2 ? (bytes[i++] ?? 0) : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    result += BASE64URL_ALPHABET[(triplet >> 18) & 0x3f];
    result += BASE64URL_ALPHABET[(triplet >> 12) & 0x3f];
    if (hasB1) {
      result += BASE64URL_ALPHABET[(triplet >> 6) & 0x3f];
    }
    if (hasB2) {
      result += BASE64URL_ALPHABET[triplet & 0x3f];
    }
  }
  return result;
}

export function randomBytes(byteLength: number): Uint8Array {
  if (!Number.isInteger(byteLength) || byteLength <= 0) {
    throw new Error('byteLength must be a positive integer');
  }
  const out = new Uint8Array(byteLength);
  crypto.getRandomValues(out);
  return out;
}

export function randomBytesHex(byteLength: number): string {
  return bytesToHex(randomBytes(byteLength));
}

export function randomBase64Url(byteLength: number): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  if (secret.length === 0) {
    throw new Error('HMAC secret cannot be empty');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, toArrayBuffer(encoder.encode(message)));
  return bytesToHex(new Uint8Array(sig));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function buildHelloAuthCanonicalPayload(params: {
  mobileDeviceId: string;
  pcDeviceId: string;
  timestamp: number;
  nonce: string;
}): string {
  return `INKDROP_HELLO_V1|${params.mobileDeviceId}|${params.pcDeviceId}|${params.timestamp}|${params.nonce}`;
}

export async function signHelloAuth(params: {
  deviceToken: string;
  mobileDeviceId: string;
  pcDeviceId: string;
  timestamp: number;
  nonce: string;
}): Promise<string> {
  const canonical = buildHelloAuthCanonicalPayload(params);
  return hmacSha256Hex(params.deviceToken, canonical);
}

export async function verifyHelloAuth(params: {
  deviceToken: string;
  mobileDeviceId: string;
  pcDeviceId: string;
  timestamp: number;
  nonce: string;
  hmacSignature: string;
  nowMs?: number;
  windowMs?: number;
}): Promise<{ valid: boolean; reason?: string }> {
  const nowMs = params.nowMs ?? Date.now();
  const windowMs = params.windowMs ?? AUTH_REPLAY_WINDOW_MS;

  if (!Number.isFinite(params.timestamp)) {
    return { valid: false, reason: 'Invalid auth timestamp' };
  }
  if (Math.abs(nowMs - params.timestamp) > windowMs) {
    return { valid: false, reason: 'Authentication timestamp outside replay window' };
  }
  if (!params.nonce || params.nonce.length > 128) {
    return { valid: false, reason: 'Invalid auth nonce' };
  }
  if (!params.deviceToken) {
    return { valid: false, reason: 'Missing device token' };
  }

  const expected = await signHelloAuth({
    deviceToken: params.deviceToken,
    mobileDeviceId: params.mobileDeviceId,
    pcDeviceId: params.pcDeviceId,
    timestamp: params.timestamp,
    nonce: params.nonce,
  });

  if (!constantTimeEqual(expected, params.hmacSignature)) {
    return { valid: false, reason: 'HMAC signature mismatch' };
  }
  return { valid: true };
}
