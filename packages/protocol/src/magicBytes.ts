export interface DetectedImageFormat {
  ext: 'jpg' | 'png' | 'webp' | 'heic';
  mimeType: string;
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end && i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

export function detectImageMagicBytes(bytes: Uint8Array): DetectedImageFormat | null {
  if (bytes.byteLength < 6) {
    return null;
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: 'png', mimeType: 'image/png' };
  }

  // WEBP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    asciiSlice(bytes, 0, 4) === 'RIFF' &&
    asciiSlice(bytes, 8, 12) === 'WEBP'
  ) {
    return { ext: 'webp', mimeType: 'image/webp' };
  }

  // HEIC / HEIF ISO BMFF: ....ftyp<brand>
  if (
    bytes.byteLength >= 12 &&
    asciiSlice(bytes, 4, 8) === 'ftyp' &&
    HEIC_BRANDS.has(asciiSlice(bytes, 8, 12))
  ) {
    return { ext: 'heic', mimeType: 'image/heic' };
  }

  return null;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export function sanitizeIdSegment(raw: string): string {
  if (!SAFE_ID_REGEX.test(raw)) {
    throw new Error(`Unsafe identifier segment rejected: "${raw}"`);
  }
  return raw;
}
