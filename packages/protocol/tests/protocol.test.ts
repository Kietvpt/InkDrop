import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHUNK_SIZE_BYTES,
  MAX_IMAGE_SIZE_BYTES,
  PROTOCOL_VERSION,
  sha256Hex,
  signHelloAuth,
  verifyHelloAuth,
  generateDeviceId,
  generatePairingCode,
  createPairingQrPayload,
  isPairingExpired,
  validatePairingQrPayload,
  splitToChunks,
  encodeBinaryChunkFrame,
  decodeBinaryChunkFrame,
  ChunkAssembler,
  detectImageMagicBytes,
} from '@inkdrop/protocol';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeSyntheticJpeg(sizeBytes: number): Uint8Array {
  const bytes = new Uint8Array(sizeBytes);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < sizeBytes - 2; i++) {
    bytes[i] = (i * 31 + 17) & 0xff;
  }
  bytes[sizeBytes - 2] = 0xff;
  bytes[sizeBytes - 1] = 0xd9;
  return bytes;
}

describe('SDD-001 AC-01 & AC-02: @inkdrop/protocol Pure P2P Core', () => {
  it('P-01: splits a multi-chunk image into 16 KB chunks, round-trips binary framing, and reassembles with exact SHA-256', async () => {
    const original = makeSyntheticJpeg(CHUNK_SIZE_BYTES * 3 + 5123);
    const expectedSha256 = await sha256Hex(original);

    const frames = splitToChunks('file-01', original, CHUNK_SIZE_BYTES);
    expect(frames.length).toBe(4);
    expect(frames[0]?.payload.byteLength).toBe(CHUNK_SIZE_BYTES);
    expect(frames[3]?.payload.byteLength).toBe(5123);

    const assembler = new ChunkAssembler({
      fileId: 'file-01',
      expectedSizeBytes: original.byteLength,
      expectedSha256,
      totalChunks: frames.length,
    });

    for (const frame of frames) {
      const wireBytes = encodeBinaryChunkFrame(frame);
      const decoded = decodeBinaryChunkFrame(wireBytes);
      expect(decoded.fileId).toBe(frame.fileId);
      expect(decoded.chunkIndex).toBe(frame.chunkIndex);
      expect(decoded.totalChunks).toBe(frame.totalChunks);
      assembler.addChunk(decoded);
    }

    expect(assembler.isComplete()).toBe(true);
    const reassembled = await assembler.finalize();
    expect(reassembled.byteLength).toBe(original.byteLength);
    expect(await sha256Hex(reassembled)).toBe(expectedSha256);
    expect(Buffer.compare(Buffer.from(reassembled), Buffer.from(original))).toBe(0);
  });

  it('P-02: detects a single tampered byte during ChunkAssembler.finalize()', async () => {
    const original = makeSyntheticJpeg(CHUNK_SIZE_BYTES * 2 + 128);
    const expectedSha256 = await sha256Hex(original);
    const frames = splitToChunks('file-tamper', original);

    // Flip 1 byte in chunk 1
    const tamperedChunk1 = new Uint8Array(frames[1]!.payload);
    tamperedChunk1[42] = (tamperedChunk1[42]! ^ 0x01) & 0xff;
    frames[1] = { ...frames[1]!, payload: tamperedChunk1 };

    const assembler = new ChunkAssembler({
      fileId: 'file-tamper',
      expectedSizeBytes: original.byteLength,
      expectedSha256,
      totalChunks: frames.length,
    });

    for (const frame of frames) {
      assembler.addChunk(frame);
    }

    await expect(assembler.finalize()).rejects.toThrow(/sha-256|hash|integrity/i);
  });

  it('P-03: rejects oversized expectedSizeBytes (> 20 MB) and out-of-range chunkIndex', () => {
    expect(
      () =>
        new ChunkAssembler({
          fileId: 'too-big',
          expectedSizeBytes: MAX_IMAGE_SIZE_BYTES + 1,
          expectedSha256: '0'.repeat(64),
          totalChunks: 2000,
        }),
    ).toThrow(/size|limit|exceed/i);

    const assembler = new ChunkAssembler({
      fileId: 'range-test',
      expectedSizeBytes: 100,
      expectedSha256: '0'.repeat(64),
      totalChunks: 1,
    });

    expect(() =>
      assembler.addChunk({
        fileId: 'range-test',
        chunkIndex: 5,
        totalChunks: 1,
        payload: new Uint8Array(100),
      }),
    ).toThrow(/index|range/i);
  });

  it('P-04: creates valid QR Pairing Payload with 8-digit code, 5-min expiration, and zero API keys', () => {
    const pcDeviceId = generateDeviceId();
    expect(pcDeviceId).toMatch(/^INK-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);

    const code = generatePairingCode();
    expect(code).toMatch(/^\d{4}-\d{4}$/);

    const nowMs = Date.parse('2026-12-13T16:00:00Z');
    const payload = createPairingQrPayload({
      pcDeviceId,
      pcName: 'Sir-Workstation',
      signalingUrl: 'ws://127.0.0.1:8788',
      nowMs,
    });

    expect(payload.v).toBe(PROTOCOL_VERSION);
    expect(payload.pcDeviceId).toBe(pcDeviceId);
    expect(payload.pairingCode).toMatch(/^\d{4}-\d{4}$/);
    expect(payload.pairingSecret.length).toBeGreaterThanOrEqual(32);
    expect(isPairingExpired(payload, nowMs + 4 * 60_000)).toBe(false);
    expect(isPairingExpired(payload, nowMs + 6 * 60_000)).toBe(true);

    const serialized = JSON.stringify(payload).toLowerCase();
    expect(serialized).not.toContain('apikey');
    expect(serialized).not.toContain('gemini');

    const validated = validatePairingQrPayload(JSON.parse(JSON.stringify(payload)));
    expect(validated.pcDeviceId).toBe(pcDeviceId);
  });

  it('P-05: signs and verifies HELLO_AUTH with HMAC-SHA256 and enforces ±60s anti-replay window', async () => {
    const nowMs = Date.parse('2026-12-13T16:30:00Z');
    const deviceToken = 'tok_super_secret_device_token_256bit_value';
    const mobileDeviceId = 'MOB-1111-2222';
    const pcDeviceId = 'INK-AAAA-BBBB-CCCC';
    const nonce = 'nonce_abcdef123456';

    const hmacSignature = await signHelloAuth({
      deviceToken,
      mobileDeviceId,
      pcDeviceId,
      timestamp: nowMs,
      nonce,
    });

    const okResult = await verifyHelloAuth({
      deviceToken,
      mobileDeviceId,
      pcDeviceId,
      timestamp: nowMs,
      nonce,
      hmacSignature,
      nowMs: nowMs + 15_000,
    });
    expect(okResult.valid).toBe(true);

    // Wrong token
    const badToken = await verifyHelloAuth({
      deviceToken: 'wrong_token',
      mobileDeviceId,
      pcDeviceId,
      timestamp: nowMs,
      nonce,
      hmacSignature,
      nowMs: nowMs + 5_000,
    });
    expect(badToken.valid).toBe(false);

    // Replay / expired beyond ±60s
    const expiredResult = await verifyHelloAuth({
      deviceToken,
      mobileDeviceId,
      pcDeviceId,
      timestamp: nowMs,
      nonce,
      hmacSignature,
      nowMs: nowMs + 65_000,
    });
    expect(expiredResult.valid).toBe(false);

    // Future clock skew beyond ±60s
    const futureResult = await verifyHelloAuth({
      deviceToken,
      mobileDeviceId,
      pcDeviceId,
      timestamp: nowMs + 65_000,
      nonce,
      hmacSignature: await signHelloAuth({
        deviceToken,
        mobileDeviceId,
        pcDeviceId,
        timestamp: nowMs + 65_000,
        nonce,
      }),
      nowMs,
    });
    expect(futureResult.valid).toBe(false);
  });

  it('P-06: packages/protocol/src has zero Node-only or DOM-only imports/references', () => {
    const srcDir = path.resolve(__dirname, '../src');
    const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/from\s+['"](fs|path|crypto|http|os|buffer)['"]/);
      expect(content).not.toMatch(/\b(window|document)\./);
    }
  });

  it('detects valid JPEG, PNG, WEBP, HEIC magic bytes and rejects executables/text', () => {
    expect(detectImageMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))?.ext).toBe('jpg');
    expect(
      detectImageMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.ext,
    ).toBe('png');
    expect(
      detectImageMagicBytes(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
      )?.ext,
    ).toBe('webp');
    expect(
      detectImageMagicBytes(
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]),
      )?.ext,
    ).toBe('heic');

    // MZ executable header
    expect(detectImageMagicBytes(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]))).toBeNull();
    // Plain text
    expect(detectImageMagicBytes(new TextEncoder().encode('#!/bin/bash\nrm -rf /'))).toBeNull();
  });
});
