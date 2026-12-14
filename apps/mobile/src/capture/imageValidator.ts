import {
  detectImageMagicBytes,
  MAX_FILES_PER_NOTE,
  MAX_IMAGE_SIZE_BYTES,
  randomBytes,
  sha256Hex,
  type NotePipelineStatus,
} from '@inkdrop/protocol';

const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type QueuedNoteStatus = 'PENDING' | 'SENDING' | 'SYNCED' | 'FAILED_REJECTED';

export interface QueuedNoteFile {
  fileId: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  bytes: Uint8Array;
}

export interface QueuedNote {
  noteId: string;
  streamId: string;
  capturedAt: string;
  createdOrder: number;
  tags: string[];
  caption?: string;
  files: QueuedNoteFile[];
  status: QueuedNoteStatus;
  savedDateFolder?: string;
  errorReason?: string;
  pipelineStatus?: NotePipelineStatus;
  pipelineDetail?: string;
}

export interface CaptureFileInput {
  bytes: Uint8Array;
  mimeType?: string;
}

export interface PrepareCapturedNoteInput {
  streamId: string;
  files: CaptureFileInput[];
  capturedAt?: string;
  tags?: string[];
  caption?: string;
}

let lastUlidTime = 0;
let lastUlidCounter = 0;

/**
 * Generates a Crockford Base32 26-character ULID (48-bit timestamp + 80-bit randomness).
 */
export function generateUlid(nowMs: number = Date.now()): string {
  let ts = Math.max(0, Math.floor(nowMs));
  if (ts === lastUlidTime) {
    lastUlidCounter += 1;
  } else {
    lastUlidTime = ts;
    lastUlidCounter = 0;
  }

  const timeChars = new Array<string>(10);
  let t = ts;
  for (let i = 9; i >= 0; i--) {
    timeChars[i] = CROCKFORD_BASE32[t % 32] ?? '0';
    t = Math.floor(t / 32);
  }

  const rand = randomBytes(10);
  // Mix monotonic counter into last 2 random bytes to avoid same-ms collisions
  rand[8] = ((rand[8] ?? 0) ^ ((lastUlidCounter >> 8) & 0xff)) & 0xff;
  rand[9] = ((rand[9] ?? 0) ^ (lastUlidCounter & 0xff)) & 0xff;

  const randChars = new Array<string>(16);
  let bitBuffer = 0;
  let bitCount = 0;
  let outIdx = 0;
  for (let i = 0; i < rand.length && outIdx < 16; i++) {
    bitBuffer = (bitBuffer << 8) | (rand[i] ?? 0);
    bitCount += 8;
    while (bitCount >= 5 && outIdx < 16) {
      bitCount -= 5;
      const idx = (bitBuffer >> bitCount) & 0x1f;
      randChars[outIdx++] = CROCKFORD_BASE32[idx] ?? '0';
    }
  }

  return `${timeChars.join('')}${randChars.join('')}`;
}

export async function prepareCapturedNote(
  input: PrepareCapturedNoteInput,
): Promise<QueuedNote> {
  if (!input.streamId.trim()) {
    throw new Error('streamId is required');
  }
  if (input.files.length === 0) {
    throw new Error('At least one image file is required');
  }
  if (input.files.length > MAX_FILES_PER_NOTE) {
    throw new Error(
      `File count ${input.files.length} exceeds limit of ${MAX_FILES_PER_NOTE} photos per note`,
    );
  }

  const capturedAt = input.capturedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(capturedAt))) {
    throw new Error('Invalid capturedAt ISO timestamp');
  }

  const noteId = generateUlid(Date.parse(capturedAt));
  const preparedFiles: QueuedNoteFile[] = [];

  for (let i = 0; i < input.files.length; i++) {
    const file = input.files[i];
    if (!file) continue;

    if (file.bytes.byteLength === 0) {
      throw new Error(`Image #${i + 1} is empty`);
    }
    if (file.bytes.byteLength > MAX_IMAGE_SIZE_BYTES) {
      throw new Error(
        `Image #${i + 1} exceeds 20 MB limit (${file.bytes.byteLength} bytes)`,
      );
    }

    const detected = detectImageMagicBytes(file.bytes);
    if (!detected) {
      throw new Error(
        `Image #${i + 1} failed magic bytes validation (unsupported image format)`,
      );
    }

    const hash = await sha256Hex(file.bytes);
    preparedFiles.push({
      fileId: `${noteId}-p${String(i + 1).padStart(2, '0')}`,
      mimeType: detected.mimeType,
      sizeBytes: file.bytes.byteLength,
      sha256: hash,
      bytes: file.bytes,
    });
  }

  const cleanTags = (input.tags ?? [])
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  const cleanCaption = input.caption?.trim();

  return {
    noteId,
    streamId: input.streamId.trim(),
    capturedAt,
    createdOrder: Date.now(),
    tags: cleanTags,
    ...(cleanCaption ? { caption: cleanCaption } : {}),
    files: preparedFiles,
    status: 'PENDING',
  };
}
