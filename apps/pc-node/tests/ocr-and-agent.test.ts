import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  randomBase64Url,
  sha256Hex,
  signHelloAuth,
  splitToChunks,
} from '@inkdrop/protocol';
import {
  AevumInboxAgentTrigger,
  createPcNodeServer,
  GeminiOcrProvider,
  NoteStorageEngine,
  OcrProviderRouter,
  OllamaOcrProvider,
  PcNodeStore,
  PeerSessionHandler,
  type CliExecRunner,
  type PcNodeServerInstance,
  type ToastNotifier,
} from '../src/index.js';

function makeValidJpeg(size = 1024): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) {
    bytes[i] = (i * 19) & 0xff;
  }
  return bytes;
}

describe('SDD-003: PC-Only Settings & API Key Masking (AC-01, SEC-01, SEC-02)', () => {
  let tempDir: string;
  let server: PcNodeServerInstance | null = null;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-sdd003-api-'));
  });

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('stores geminiApiKey strictly on PC, masks it in GET /api/settings and /api/status, and enforces CSRF', async () => {
    server = createPcNodeServer({ host: '127.0.0.1', port: 0, dataDir: tempDir });
    const { url } = await server.start();
    const secretKey = 'AIzaSySUPER_SECRET_TEST_KEY_9876';

    // Reject PUT /api/settings without CSRF (SEC-02)
    const noCsrf = await fetch(`${url}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ geminiApiKey: secretKey }),
    });
    expect(noCsrf.status).toBe(403);

    // Update settings with CSRF
    const putRes = await fetch(`${url}/api/settings`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': server.csrfToken,
      },
      body: JSON.stringify({
        geminiApiKey: secretKey,
        geminiModel: 'gemini-2.5-flash',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        ollamaModel: 'vintern-1b',
        agentTriggerMode: 'plan-only',
        windowsToastEnabled: false,
      }),
    });
    expect(putRes.status).toBe(200);
    const putText = await putRes.text();
    expect(putText).not.toContain(secretKey);

    // GET /api/settings must NEVER return plaintext key (SEC-01)
    const getRes = await fetch(`${url}/api/settings`);
    expect(getRes.status).toBe(200);
    const getText = await getRes.text();
    expect(getText).not.toContain(secretKey);
    const getJson = JSON.parse(getText) as {
      settings: {
        geminiApiKeyConfigured: boolean;
        geminiApiKeyHint?: string;
        ollamaModel: string;
        agentTriggerMode: string;
        windowsToastEnabled: boolean;
      };
    };
    expect(getJson.settings.geminiApiKeyConfigured).toBe(true);
    expect(getJson.settings.geminiApiKeyHint).toContain('9876');
    expect(getJson.settings.ollamaModel).toBe('vintern-1b');
    expect(getJson.settings.agentTriggerMode).toBe('plan-only');
    expect(getJson.settings.windowsToastEnabled).toBe(false);

    // GET /api/status must also NEVER leak plaintext key
    const statusText = await (await fetch(`${url}/api/status`)).text();
    expect(statusText).not.toContain(secretKey);

    // Persistence verified via fresh store instance & clearGeminiApiKey works
    const reloaded = new PcNodeStore(tempDir);
    expect(reloaded.getSettings().geminiApiKey).toBe(secretKey);

    const clearRes = await fetch(`${url}/api/settings`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': server.csrfToken,
      },
      body: JSON.stringify({ clearGeminiApiKey: true }),
    });
    expect(clearRes.status).toBe(200);
    expect(reloaded.getSettings().geminiApiKey).toBeUndefined();
  });
});

describe('SDD-003: OCR Adapters — Gemini 2.5 Flash & Local Ollama (AC-02, AC-03)', () => {
  let tempDir: string;
  let sampleImgPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-sdd003-ocr-'));
    sampleImgPath = path.join(tempDir, 'note.jpg');
    fs.writeFileSync(sampleImgPath, makeValidJpeg(512));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('GeminiOcrProvider sends x-goog-api-key header (never in URL), parses Markdown & tasks', async () => {
    const emptyProvider = new GeminiOcrProvider({ apiKey: '' });
    expect(await emptyProvider.isAvailable()).toBe(false);

    let capturedUrl = '';
    let capturedApiHeader = '';
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedApiHeader = headers.get('x-goog-api-key') ?? '';
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: [
                      '# Ghi chú kiến trúc InkDrop',
                      '',
                      '- Thêm OCR adapter Gemini & Ollama',
                      '- [ ] Viết bộ test khóa SHA-256',
                      '- [ ] Kiểm tra Live Browser QA',
                    ].join('\n'),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new GeminiOcrProvider({
      apiKey: 'AIzaSyTEST_HEADER_KEY',
      model: 'gemini-2.5-flash',
      fetchFn: mockFetch,
    });
    expect(await provider.isAvailable()).toBe(true);

    const res = await provider.extractMarkdown({
      noteId: '01TESTNOTE',
      imagePaths: [sampleImgPath],
      projectContextHint: 'InkDrop',
    });

    expect(capturedUrl).toContain('gemini-2.5-flash:generateContent');
    expect(capturedUrl).not.toContain('AIzaSyTEST_HEADER_KEY');
    expect(capturedApiHeader).toBe('AIzaSyTEST_HEADER_KEY');
    expect(res.title).toBe('Ghi chú kiến trúc InkDrop');
    expect(res.detectedTasks).toEqual([
      'Viết bộ test khóa SHA-256',
      'Kiểm tra Live Browser QA',
    ]);
    expect(res.providerName).toBe('gemini-2.5-flash');
  });

  it('OllamaOcrProvider checks /api/tags gracefully and extracts Markdown via /api/chat', async () => {
    const offlineProvider = new OllamaOcrProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5vl:3b',
      fetchFn: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    });
    expect(await offlineProvider.isAvailable()).toBe(false);

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5vl:3b' }] }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          message: {
            content: '# Note Local OCR\n\n- [ ] Triển khai chế độ Plan-Only\n',
          },
        }),
        { status: 200 },
      );
    });

    const provider = new OllamaOcrProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5vl:3b',
      fetchFn: mockFetch,
    });
    expect(await provider.isAvailable()).toBe(true);

    const result = await provider.extractMarkdown({
      noteId: '01LOCALNOTE',
      imagePaths: [sampleImgPath],
    });
    expect(result.title).toBe('Note Local OCR');
    expect(result.detectedTasks).toEqual(['Triển khai chế độ Plan-Only']);
    expect(result.providerName).toBe('ollama:qwen2.5vl:3b');
  });
});

describe('SDD-003: 3-Layer Safe Plan-Only Agent Trigger (AC-05, SEC-03, SEC-04)', () => {
  let tempWorkspace: string;

  beforeEach(() => {
    tempWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-sdd003-ws-'));
  });

  afterEach(() => {
    fs.rmSync(tempWorkspace, { recursive: true, force: true });
  });

  it('writes atomic idempotent .aevum/inkdrop_inbox.json, enforces plan-only prompt, invokes safe CLI & Toast, and blocks traversal', async () => {
    const cliCalls: Array<{ cmd: string; args: string[] }> = [];
    const cliRunner: CliExecRunner = async (cmd, args) => {
      cliCalls.push({ cmd, args });
      return { ok: true, detail: 'dispatched' };
    };
    const toastCalls: Array<{ title: string; body: string }> = [];
    const toastNotifier: ToastNotifier = async (title, body) => {
      toastCalls.push({ title, body });
    };

    const trigger = new AevumInboxAgentTrigger({
      cliCommand: 'agy',
      cliRunner,
      toastNotifier,
      toastEnabled: true,
    });

    const payload = {
      noteId: '01AGENTNOTE001',
      streamId: 'uiporge',
      streamName: 'UIPorge',
      projectWorkspacePath: tempWorkspace,
      markdownPath: path.join(tempWorkspace, '.inkdrop', '2026-12-14', 'note.md'),
      imagePaths: [path.join(tempWorkspace, '.inkdrop', '2026-12-14', 'note.jpg')],
      mode: 'plan-only' as const,
    };

    const first = await trigger.trigger(payload);
    expect(first.triggered).toBe(true);
    expect(first.mode).toBe('plan-only');

    // Inbox file exists and has 1 UNREAD ticket
    const inboxPath = path.join(tempWorkspace, '.aevum', 'inkdrop_inbox.json');
    expect(fs.existsSync(inboxPath)).toBe(true);
    const inbox = JSON.parse(fs.readFileSync(inboxPath, 'utf8')) as Array<{
      noteId: string;
      status: string;
      mode: string;
      prompt: string;
    }>;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.noteId).toBe('01AGENTNOTE001');
    expect(inbox[0]?.status).toBe('UNREAD');
    expect(inbox[0]?.mode).toBe('plan-only');
    expect(inbox[0]?.prompt.toLowerCase()).toMatch(/plan-only|không tự sửa/);

    // Safe CLI called via argv array (SEC-04) + Toast fired
    expect(cliCalls).toHaveLength(1);
    expect(cliCalls[0]?.cmd).toBe('agy');
    expect(toastCalls).toHaveLength(1);

    // Duplicate noteId must NOT duplicate inbox ticket or double-trigger CLI
    await trigger.trigger(payload);
    const inboxAfterDup = JSON.parse(fs.readFileSync(inboxPath, 'utf8')) as unknown[];
    expect(inboxAfterDup).toHaveLength(1);
    expect(cliCalls).toHaveLength(1);

    // inbox-only mode writes ticket but skips CLI execution
    await trigger.trigger({
      ...payload,
      noteId: '01AGENTNOTE002',
      mode: 'inbox-only',
    });
    expect(cliCalls).toHaveLength(1);

    // SEC-03: reject workspace path traversal
    await expect(
      trigger.trigger({
        ...payload,
        noteId: '01BADPATH',
        projectWorkspacePath: `${tempWorkspace}/../../Windows`,
      }),
    ).rejects.toThrow(/traversal|unsafe/i);
  });
});

describe('SDD-003: E2E PeerSessionHandler Pipeline & Idempotent Deduplication (AC-04, AC-06)', () => {
  let tempRoot: string;
  let dataDir: string;
  let streamDir: string;
  let workspaceDir: string;
  let store: PcNodeStore;
  let storage: NoteStorageEngine;
  let streamId: string;
  let mobileDeviceId: string;
  let deviceToken: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-sdd003-e2e-'));
    dataDir = path.join(tempRoot, 'data');
    streamDir = path.join(tempRoot, 'stream-notes');
    workspaceDir = path.join(tempRoot, 'project-ws');
    fs.mkdirSync(streamDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    store = new PcNodeStore(dataDir);
    store.updateSettings({
      geminiApiKey: 'AIzaSyE2E_KEY_1234',
      geminiModel: 'gemini-2.5-flash',
      agentTriggerMode: 'plan-only',
      windowsToastEnabled: false,
    });
    storage = new NoteStorageEngine(store);

    const stream = store.createStream({
      name: 'UIPorge',
      targetPath: streamDir,
      ocrMode: 'gemini',
      agentTriggerEnabled: true,
      agentWorkspacePath: workspaceDir,
    });
    streamId = stream.id;

    const pairing = store.createPairingSession('ws://127.0.0.1:8788');
    const paired = store.completePairing({
      pairingCode: pairing.pairingCode,
      pairingSecret: pairing.pairingSecret,
      mobileDeviceId: 'INK-MOB3-4444-5555',
      mobileName: 'Sir Android',
    });
    mobileDeviceId = paired.device.mobileDeviceId;
    deviceToken = paired.deviceToken;
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  async function authenticate(handler: PeerSessionHandler): Promise<void> {
    const pcDeviceId = store.getIdentity().deviceId;
    const timestamp = Date.now();
    const nonce = randomBase64Url(16);
    const hmacSignature = await signHelloAuth({
      deviceToken,
      mobileDeviceId,
      pcDeviceId,
      timestamp,
      nonce,
    });
    const res = await handler.handleControlMessage({
      type: 'HELLO_AUTH',
      mobileDeviceId,
      mobileName: 'Sir Android',
      pcDeviceId,
      timestamp,
      nonce,
      hmacSignature,
    });
    expect(res[0]?.type).toBe('AUTH_OK');
  }

  async function sendNote(handler: PeerSessionHandler, noteId: string) {
    const jpeg = makeValidJpeg(2048);
    const hash = await sha256Hex(jpeg);
    const chunks = splitToChunks(`${noteId}-p1`, jpeg);

    await handler.handleControlMessage({
      type: 'NOTE_BEGIN',
      noteId,
      streamId,
      capturedAt: '2026-12-14T18:00:00+07:00',
      tags: ['#idea'],
      caption: 'Handwritten test',
      files: [
        {
          fileId: `${noteId}-p1`,
          mimeType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          sha256: hash,
          totalChunks: chunks.length,
        },
      ],
    });

    for (const chunk of chunks) {
      handler.handleBinaryChunk(chunk);
    }

    return handler.handleControlMessage({
      type: 'NOTE_COMMIT',
      noteId,
    });
  }

  it('runs SAVE -> OCR -> atomic .md update -> Agent Trigger -> NOTE_STATUS_UPDATE, and skips both on duplicate noteId', async () => {
    let ocrCalls = 0;
    const mockGeminiFetch: typeof fetch = vi.fn(async () => {
      ocrCalls += 1;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '# Thiết kế Pipeline SDD-003\n\nNội dung chữ viết tay rõ nét.\n\n- [ ] Tạo Plan chờ Sir duyệt',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const ocrRouter = new OcrProviderRouter(store, { geminiFetchFn: mockGeminiFetch });
    let agentTriggerCount = 0;
    const baseTrigger = new AevumInboxAgentTrigger({ toastEnabled: false });
    const spyTrigger = {
      id: baseTrigger.id,
      async trigger(p: Parameters<typeof baseTrigger.trigger>[0]) {
        agentTriggerCount += 1;
        return baseTrigger.trigger(p);
      },
    };

    const handler = new PeerSessionHandler(store, storage, {
      ocrRouter,
      agentTrigger: spyTrigger,
    });
    await authenticate(handler);

    // First delivery: full pipeline runs
    const responses = await sendNote(handler, '01E2ENOTE0001');
    expect(responses.map((r) => r.type)).toEqual([
      'NOTE_ACK',
      'NOTE_STATUS_UPDATE',
      'NOTE_STATUS_UPDATE',
    ]);
    expect(responses[0]).toMatchObject({ type: 'NOTE_ACK', status: 'SAVED' });
    expect(responses[1]).toMatchObject({ type: 'NOTE_STATUS_UPDATE', status: 'OCR_DONE' });
    expect(responses[2]).toMatchObject({
      type: 'NOTE_STATUS_UPDATE',
      status: 'AGENT_TRIGGERED',
    });

    // Verify enriched Markdown file preserves image link and has OCR body
    const dateDir = path.join(streamDir, '2026-12-14');
    const mdFile = fs.readdirSync(dateDir).find((f) => f.endsWith('.md'))!;
    const mdContent = fs.readFileSync(path.join(dateDir, mdFile), 'utf8');
    expect(mdContent).toContain('ocrProvider: "gemini-2.5-flash"');
    expect(mdContent).toContain('status: "agent_triggered"');
    expect(mdContent).toContain('Thiết kế Pipeline SDD-003');
    expect(mdContent).toContain('Tạo Plan chờ Sir duyệt');
    expect(mdContent).toContain('.jpg)');

    // Verify Aevum inbox received UNREAD ticket
    const inboxPath = path.join(workspaceDir, '.aevum', 'inkdrop_inbox.json');
    expect(fs.existsSync(inboxPath)).toBe(true);
    expect(ocrCalls).toBe(1);
    expect(agentTriggerCount).toBe(1);

    // Second delivery (duplicate noteId): MUST NOT re-run OCR or Agent Trigger (Red Line #8)
    const dupResponses = await sendNote(handler, '01E2ENOTE0001');
    expect(dupResponses).toHaveLength(1);
    expect(dupResponses[0]).toMatchObject({
      type: 'NOTE_ACK',
      status: 'DUPLICATE_IGNORED',
    });
    expect(ocrCalls).toBe(1);
    expect(agentTriggerCount).toBe(1);
  });

  it('gracefully falls back when OCR throws, keeping original image & .md intact with NOTE_ACK(SAVED)', async () => {
    const failingFetch: typeof fetch = vi.fn(async () => {
      throw new Error('Gemini API network error');
    });
    const ocrRouter = new OcrProviderRouter(store, { geminiFetchFn: failingFetch });
    const handler = new PeerSessionHandler(store, storage, {
      ocrRouter,
      agentTrigger: new AevumInboxAgentTrigger({ toastEnabled: false }),
    });
    await authenticate(handler);

    const responses = await sendNote(handler, '01E2EFALLBACK1');
    expect(responses[0]).toMatchObject({ type: 'NOTE_ACK', status: 'SAVED' });

    const dateDir = path.join(streamDir, '2026-12-14');
    const files = fs.readdirSync(dateDir);
    expect(files.some((f) => f.endsWith('.jpg'))).toBe(true);
    expect(files.some((f) => f.endsWith('.md'))).toBe(true);
  });
});
