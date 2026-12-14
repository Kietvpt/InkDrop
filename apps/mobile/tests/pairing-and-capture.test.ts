import { describe, expect, it } from 'vitest';
import {
  createPairingQrPayload,
  MAX_FILES_PER_NOTE,
  MAX_IMAGE_SIZE_BYTES,
} from '@inkdrop/protocol';
import {
  createManualPairingConfig,
  parsePairingQrJson,
  sanitizePairingForStorage,
} from '../src/p2p/pairingManager.js';
import {
  generateUlid,
  prepareCapturedNote,
} from '../src/capture/imageValidator.js';

function makeValidJpeg(size = 1024): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 16));
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) {
    bytes[i] = (i * 31) & 0xff;
  }
  return bytes;
}

function makeValidPng(size = 512): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 16));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

describe('SDD-002: Pairing Manager & Zero-API-Key Guard (AC-01, SEC-01)', () => {
  it('parses valid QR JSON payload into PairedPcConfig without any API keys', () => {
    const now = Date.parse('2026-12-14T10:00:00.000Z');
    const qr = createPairingQrPayload({
      pcDeviceId: 'INK-1111-2222-3333',
      pcName: 'Sir-Workstation',
      signalingUrl: 'ws://127.0.0.1:8788',
      nowMs: now,
    });

    const paired = parsePairingQrJson(JSON.stringify(qr), {
      mobileName: 'Sir Android',
      nowMs: now + 10_000,
    });

    expect(paired.pcDeviceId).toBe('INK-1111-2222-3333');
    expect(paired.pcName).toBe('Sir-Workstation');
    expect(paired.signalingUrl).toBe('ws://127.0.0.1:8788');
    expect(paired.deviceToken).toBe(qr.pairingSecret);
    expect(paired.mobileDeviceId).toMatch(/^INK-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(paired.revoked).toBe(false);
  });

  it('rejects expired QR payload and malformed JSON', () => {
    const now = Date.parse('2026-12-14T10:00:00.000Z');
    const qr = createPairingQrPayload({
      pcDeviceId: 'INK-1111-2222-3333',
      pcName: 'Sir-Workstation',
      signalingUrl: 'ws://127.0.0.1:8788',
      ttlMs: 60_000,
      nowMs: now,
    });

    expect(() =>
      parsePairingQrJson(JSON.stringify(qr), { nowMs: now + 120_000 }),
    ).toThrow(/expired/i);

    expect(() => parsePairingQrJson('not-json')).toThrow();
  });

  it('supports manual 8-digit pairing code and rejects invalid format', () => {
    const config = createManualPairingConfig({
      pcDeviceId: 'INK-AAAA-BBBB-CCCC',
      pcName: 'Office PC',
      signalingUrl: 'wss://signal.inkdrop.workers.dev',
      pairingCode: '8492-3175',
      pairingSecret: 'a'.repeat(43),
      mobileName: 'Pixel 9',
    });

    expect(config.pcDeviceId).toBe('INK-AAAA-BBBB-CCCC');
    expect(config.deviceToken).toBe('a'.repeat(43));

    expect(() =>
      createManualPairingConfig({
        pcDeviceId: 'INK-AAAA-BBBB-CCCC',
        pcName: 'Office PC',
        signalingUrl: 'wss://signal.inkdrop.workers.dev',
        pairingCode: '1234',
        pairingSecret: 'a'.repeat(43),
      }),
    ).toThrow(/pairingCode/i);
  });

  it('Red Line #4: strips/forbids any OCR API key fields from stored pairing config', () => {
    const rawWithSecret = {
      pcDeviceId: 'INK-1111-2222-3333',
      pcName: 'Sir-Workstation',
      signalingUrl: 'ws://127.0.0.1:8788',
      mobileDeviceId: 'INK-9999-8888-7777',
      mobileName: 'Sir Android',
      deviceToken: 'b'.repeat(43),
      pairedAt: '2026-12-14T10:00:00.000Z',
      revoked: false,
      geminiApiKey: 'AIzaSyLEAKED_KEY',
      apiKey: 'sk-leaked',
      ocrApiKey: 'secret-ocr',
    } as Record<string, unknown>;

    const sanitized = sanitizePairingForStorage(rawWithSecret);
    expect('geminiApiKey' in sanitized).toBe(false);
    expect('apiKey' in sanitized).toBe(false);
    expect('ocrApiKey' in sanitized).toBe(false);
  });
});

describe('SDD-002: 1-Tap Capture & Client-Side Image Validator (AC-03, SEC-02, SEC-03)', () => {
  it('prepares valid multi-page JPEG/PNG note with unique ULID, SHA-256, and preserved capturedAt', async () => {
    const id1 = generateUlid(Date.parse('2026-12-14T10:00:00.000Z'));
    const id2 = generateUlid(Date.parse('2026-12-14T10:00:01.000Z'));
    expect(id1).toHaveLength(26);
    expect(id2).toHaveLength(26);
    expect(id1).not.toBe(id2);

    const capturedAt = '2026-12-13T23:40:00+07:00';
    const note = await prepareCapturedNote({
      streamId: 'stream-uiporge',
      capturedAt,
      tags: ['#idea', '#urgent'],
      caption: 'Handwritten flow sketch',
      files: [
        { bytes: makeValidJpeg(2048), mimeType: 'image/jpeg' },
        { bytes: makeValidPng(1024), mimeType: 'image/png' },
      ],
    });

    expect(note.noteId).toHaveLength(26);
    expect(note.streamId).toBe('stream-uiporge');
    expect(note.capturedAt).toBe(capturedAt);
    expect(note.status).toBe('PENDING');
    expect(note.files).toHaveLength(2);
    expect(note.files[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(note.files[1]?.mimeType).toBe('image/png');
  });

  it('SEC-02: rejects fake image (MZ executable header disguised as image/jpeg)', async () => {
    const fakeExe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]);
    await expect(
      prepareCapturedNote({
        streamId: 'stream-uiporge',
        files: [{ bytes: fakeExe, mimeType: 'image/jpeg' }],
      }),
    ).rejects.toThrow(/magic bytes|unsupported image/i);
  });

  it('SEC-03: rejects oversized image (> 20 MB) and > 10 files per note', async () => {
    const huge = new Uint8Array(MAX_IMAGE_SIZE_BYTES + 1);
    huge[0] = 0xff;
    huge[1] = 0xd8;
    huge[2] = 0xff;
    huge[3] = 0xe0;

    await expect(
      prepareCapturedNote({
        streamId: 'stream-uiporge',
        files: [{ bytes: huge, mimeType: 'image/jpeg' }],
      }),
    ).rejects.toThrow(/20\s*MB|size|limit/i);

    const tooMany = Array.from({ length: MAX_FILES_PER_NOTE + 1 }, () => ({
      bytes: makeValidJpeg(256),
      mimeType: 'image/jpeg',
    }));

    await expect(
      prepareCapturedNote({
        streamId: 'stream-uiporge',
        files: tooMany,
      }),
    ).rejects.toThrow(/10|count|limit/i);

    await expect(
      prepareCapturedNote({
        streamId: 'stream-uiporge',
        files: [],
      }),
    ).rejects.toThrow(/at least one|empty|count/i);
  });
});
