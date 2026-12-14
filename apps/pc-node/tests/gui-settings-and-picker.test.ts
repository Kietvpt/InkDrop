import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPcNodeServer, type PcNodeServerInstance } from '../src/index.js';

describe('PC Node Native Folder Picker API (/api/fs/pick-folder)', () => {
  let tempDir: string;
  let server: PcNodeServerInstance | null = null;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkdrop-picker-test-'));
  });

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('enforces CSRF protection and returns selected folder path or cancelled state', async () => {
    let returnCancelled = false;
    server = createPcNodeServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: tempDir,
      folderPicker: async (opts) => {
        if (returnCancelled) {
          return { cancelled: true };
        }
        return {
          cancelled: false,
          path: opts?.initialPath || 'D:\\I2FLabs\\UIPorge\\.inkdrop',
        };
      },
    });
    const { url } = await server.start();

    // Missing CSRF -> 403
    const noCsrf = await fetch(`${url}/api/fs/pick-folder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Chọn thư mục' }),
    });
    expect(noCsrf.status).toBe(403);

    // Valid CSRF -> selected path
    const okRes = await fetch(`${url}/api/fs/pick-folder`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': server.csrfToken,
      },
      body: JSON.stringify({ title: 'Chọn thư mục dự án' }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      cancelled: false,
      path: 'D:\\I2FLabs\\UIPorge\\.inkdrop',
    });

    // Cancelled dialog -> graceful { cancelled: true }
    returnCancelled = true;
    const cancelRes = await fetch(`${url}/api/fs/pick-folder`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-inkdrop-csrf': server.csrfToken,
      },
      body: JSON.stringify({}),
    });
    expect(cancelRes.status).toBe(200);
    expect(await cancelRes.json()).toEqual({ cancelled: true });
  });
});
