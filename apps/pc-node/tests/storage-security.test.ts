import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_IMAGE_SIZE_BYTES } from '@inkdrop/protocol';
import { PcNodeStore } from '../src/config/store.js';
import { NoteStorageEngine } from '../src/storage/noteStorage.js';

function makeValidJpeg(bodySize = 1024): Uint8Array {
  const bytes = new Uint8Array(bodySize + 6);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length - 2; i++) {
    bytes[i] = (i * 13) & 0xff;
  }
  bytes[bytes.length - 2] = 0xff;
  bytes[bytes.length - 1] = 0xd9;
  return bytes;
}

function makeValidPng(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function makeValidWebp(): Uint8Array {
  return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]);
}

function makeValidHeic(): Uint8Array {
  return new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00]);
}

describe('SDD-001 AC-05, AC-06 & AC-07: NoteStorageEngine Atomic Date-Partitioned Storage & Security', () => {
  let tmpRoot: string;
  let dataDir: string;
  let streamRoot: string;
  let outsideDir: string;
  let store: PcNodeStore;
  let storage: NoteStorageEngine;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-storage-test-'));
    dataDir = path.join(tmpRoot, 'appdata');
    streamRoot = path.join(tmpRoot, 'project-uiporge', '.inkdrop');
    outsideDir = path.join(tmpRoot, 'outside-secret');
    fs.mkdirSync(streamRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    store = new PcNodeStore(dataDir);
    store.createStream({
      id: 'uiporge',
      name: 'UIPorge',
      targetPath: streamRoot,
      ocrMode: 'off',
      agentTriggerEnabled: false,
    });
    storage = new NoteStorageEngine(store);
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('S-01: saves photo atomically into <StreamRoot>/<YYYY-MM-DD>/ based on capturedAt with wrapper .md and zero leftover .tmp files', async () => {
    const jpeg = makeValidJpeg(2048);
    const result = await storage.saveNote({
      noteId: '01JFZ8K9A2B3C4D5E6F7G8H9J0',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T23:40:15+07:00',
      sourceDevice: 'Pixel-Android',
      tags: ['idea', 'architecture'],
      caption: 'Handwritten core note',
      files: [{ fileId: 'p1', mimeType: 'image/jpeg', bytes: jpeg }],
    });

    expect(result.status).toBe('SAVED');
    expect(result.savedDateFolder).toBe('2026-12-13');
    expect(result.savedImagePaths?.length).toBe(1);
    expect(result.savedMarkdownPath).toBeDefined();

    const dateDir = path.join(streamRoot, '2026-12-13');
    expect(fs.existsSync(dateDir)).toBe(true);

    const filesInDateDir = fs.readdirSync(dateDir);
    expect(filesInDateDir.some((f) => f.endsWith('.tmp'))).toBe(false);
    expect(filesInDateDir.some((f) => f.endsWith('.jpg') && f.startsWith('234015_'))).toBe(true);
    expect(filesInDateDir.some((f) => f.endsWith('.md') && f.startsWith('234015_'))).toBe(true);

    const savedBytes = fs.readFileSync(result.savedImagePaths![0]!);
    expect(Buffer.compare(savedBytes, Buffer.from(jpeg))).toBe(0);

    const mdContent = fs.readFileSync(result.savedMarkdownPath!, 'utf8');
    expect(mdContent).toContain('noteId: "01JFZ8K9A2B3C4D5E6F7G8H9J0"');
    expect(mdContent).toContain('capturedAt: "2026-12-13T23:40:15+07:00"');
  });

  it('S-02: deduplicates repeated noteId idempotently (DUPLICATE_IGNORED) without creating duplicate files', async () => {
    const jpeg = makeValidJpeg(1024);
    const input = {
      noteId: '01JFZ8DEDUP0001',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T23:45:00+07:00',
      sourceDevice: 'Pixel-Android',
      files: [{ fileId: 'p1', mimeType: 'image/jpeg', bytes: jpeg }],
    };

    const first = await storage.saveNote(input);
    expect(first.status).toBe('SAVED');

    const dateDir = path.join(streamRoot, '2026-12-13');
    const countAfterFirst = fs.readdirSync(dateDir).length;

    const second = await storage.saveNote(input);
    expect(second.status).toBe('DUPLICATE_IGNORED');
    expect(second.savedDateFolder).toBe('2026-12-13');
    expect(fs.readdirSync(dateDir).length).toBe(countAfterFirst);
  });

  it('S-03: rejects unknown or path-traversal streamId attacks', async () => {
    const jpeg = makeValidJpeg(512);
    const maliciousStreams = ['../outside-secret', '..\\outside-secret', 'uiporge\0evil', 'does-not-exist'];

    for (const badStream of maliciousStreams) {
      const res = await storage.saveNote({
        noteId: '01JFZ8TRAV001',
        streamId: badStream,
        capturedAt: '2026-12-13T10:00:00+07:00',
        sourceDevice: 'Attacker',
        files: [{ fileId: 'p1', mimeType: 'image/jpeg', bytes: jpeg }],
      });
      expect(res.status).toBe('REJECTED');
    }

    expect(fs.readdirSync(outsideDir).length).toBe(0);
  });

  it('S-04: rejects malicious noteId, invalid capturedAt, and symlink/junction escaping StreamRoot', async () => {
    const jpeg = makeValidJpeg(512);

    const badNoteId = await storage.saveNote({
      noteId: '../../evil',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T10:00:00+07:00',
      sourceDevice: 'Attacker',
      files: [{ fileId: 'p1', mimeType: 'image/jpeg', bytes: jpeg }],
    });
    expect(badNoteId.status).toBe('REJECTED');

    const badDate = await storage.saveNote({
      noteId: '01JFZ8DATE001',
      streamId: 'uiporge',
      capturedAt: '../../outside-secret',
      sourceDevice: 'Attacker',
      files: [{ fileId: 'p1', mimeType: 'image/jpeg', bytes: jpeg }],
    });
    expect(badDate.status).toBe('REJECTED');

    // Symlink / Junction escape inside StreamRoot pointing to outsideDir
    const evilDateLink = path.join(streamRoot, '2026-12-14');
    fs.symlinkSync(outsideDir, evilDateLink, 'junction');

    const symlinkAttempt = await storage.saveNote({
      noteId: '01JFZ8SYMLINK01',
      streamId: 'uiporge',
      capturedAt: '2026-12-14T09:00:00+07:00',
      sourceDevice: 'Attacker',
      files: [{ fileId: 'p1', mimeType: 'image/jpeg', bytes: jpeg }],
    });
    expect(symlinkAttempt.status).toBe('REJECTED');
    expect(fs.readdirSync(outsideDir).length).toBe(0);
  });

  it('S-05: rejects disguised executable (.exe) and script payloads claiming image/jpeg', async () => {
    const exePayload = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00]);
    const psPayload = new TextEncoder().encode('Invoke-Expression "malicious"');

    const exeRes = await storage.saveNote({
      noteId: '01JFZ8FAKEEXE1',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T12:00:00+07:00',
      sourceDevice: 'Attacker',
      files: [{ fileId: 'f1', mimeType: 'image/jpeg', bytes: exePayload }],
    });
    expect(exeRes.status).toBe('REJECTED');

    const psRes = await storage.saveNote({
      noteId: '01JFZ8FAKEPS1',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T12:01:00+07:00',
      sourceDevice: 'Attacker',
      files: [{ fileId: 'f1', mimeType: 'image/png', bytes: psPayload }],
    });
    expect(psRes.status).toBe('REJECTED');
  });

  it('S-06: rejects image payloads exceeding 20 MB limit', async () => {
    const oversized = new Uint8Array(MAX_IMAGE_SIZE_BYTES + 1);
    oversized[0] = 0xff;
    oversized[1] = 0xd8;
    oversized[2] = 0xff;

    const res = await storage.saveNote({
      noteId: '01JFZ8OVERSIZE1',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T12:05:00+07:00',
      sourceDevice: 'Pixel-Android',
      files: [{ fileId: 'big', mimeType: 'image/jpeg', bytes: oversized }],
    });
    expect(res.status).toBe('REJECTED');
  });

  it('S-07: accepts valid PNG, WEBP, and HEIC image formats', async () => {
    const res = await storage.saveNote({
      noteId: '01JFZ8MULTIFMT1',
      streamId: 'uiporge',
      capturedAt: '2026-12-13T14:20:00+07:00',
      sourceDevice: 'iPhone-iOS',
      files: [
        { fileId: 'p1', mimeType: 'image/png', bytes: makeValidPng() },
        { fileId: 'p2', mimeType: 'image/webp', bytes: makeValidWebp() },
        { fileId: 'p3', mimeType: 'image/heic', bytes: makeValidHeic() },
      ],
    });
    expect(res.status).toBe('SAVED');
    expect(res.savedImagePaths?.length).toBe(3);
    expect(res.savedImagePaths?.[0]).toMatch(/\.png$/);
    expect(res.savedImagePaths?.[1]).toMatch(/\.webp$/);
    expect(res.savedImagePaths?.[2]).toMatch(/\.heic$/);
  });
});
