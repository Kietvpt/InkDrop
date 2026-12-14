import type { CaptureFileInput } from './imageValidator.js';

export interface StagedPhoto {
  id: string;
  previewUrl: string;
  bytes: Uint8Array;
  mimeType: string;
  sizeBytes: number;
  name: string;
}

/**
 * Reads browser File objects into Uint8Array + object preview URLs for staging in the Drop Sheet.
 */
export async function readBrowserFiles(fileList: FileList | File[]): Promise<StagedPhoto[]> {
  const files = Array.from(fileList);
  const results: StagedPhoto[] = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file) continue;
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const previewUrl = URL.createObjectURL(file);
    results.push({
      id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      previewUrl,
      bytes,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: bytes.byteLength,
      name: file.name || `page-${i + 1}.jpg`,
    });
  }

  return results;
}

export function stagedToCaptureInputs(staged: StagedPhoto[]): CaptureFileInput[] {
  return staged.map((item) => ({
    bytes: item.bytes,
    mimeType: item.mimeType,
  }));
}

export function revokeStagedPreviews(staged: StagedPhoto[]): void {
  for (const item of staged) {
    try {
      URL.revokeObjectURL(item.previewUrl);
    } catch {
      // Ignore cleanup errors
    }
  }
}
