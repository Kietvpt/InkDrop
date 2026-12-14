import {
  CHUNK_SIZE_BYTES,
  MAX_IMAGE_SIZE_BYTES,
  type BinaryChunkFrame,
} from './types.js';
import { constantTimeEqual, sha256Hex } from './crypto.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

// Binary wire framing:
// [2 bytes: fileId UTF-8 byte length (uint16 BE)]
// [4 bytes: chunkIndex (uint32 BE)]
// [4 bytes: totalChunks (uint32 BE)]
// [N bytes: fileId UTF-8]
// [M bytes: payload]
const FIXED_HEADER_BYTES = 10;

export function splitToChunks(
  fileId: string,
  data: Uint8Array,
  chunkSize: number = CHUNK_SIZE_BYTES,
): BinaryChunkFrame[] {
  if (!fileId || fileId.length > 128) {
    throw new Error('Invalid fileId for chunking');
  }
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new Error('chunkSize must be a positive integer');
  }
  if (data.byteLength > MAX_IMAGE_SIZE_BYTES) {
    throw new Error(
      `Payload size ${data.byteLength} exceeds max limit ${MAX_IMAGE_SIZE_BYTES}`,
    );
  }
  if (data.byteLength === 0) {
    return [{ fileId, chunkIndex: 0, totalChunks: 1, payload: new Uint8Array(0) }];
  }

  const totalChunks = Math.ceil(data.byteLength / chunkSize);
  const frames: BinaryChunkFrame[] = [];
  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const start = chunkIndex * chunkSize;
    const end = Math.min(start + chunkSize, data.byteLength);
    frames.push({
      fileId,
      chunkIndex,
      totalChunks,
      payload: data.slice(start, end),
    });
  }
  return frames;
}

export function encodeBinaryChunkFrame(frame: BinaryChunkFrame): Uint8Array {
  const fileIdBytes = encoder.encode(frame.fileId);
  if (fileIdBytes.byteLength === 0 || fileIdBytes.byteLength > 255) {
    throw new Error('fileId UTF-8 byte length must be between 1 and 255');
  }

  const totalLength =
    FIXED_HEADER_BYTES + fileIdBytes.byteLength + frame.payload.byteLength;
  const buffer = new Uint8Array(totalLength);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  view.setUint16(0, fileIdBytes.byteLength, false);
  view.setUint32(2, frame.chunkIndex, false);
  view.setUint32(6, frame.totalChunks, false);

  buffer.set(fileIdBytes, FIXED_HEADER_BYTES);
  buffer.set(frame.payload, FIXED_HEADER_BYTES + fileIdBytes.byteLength);
  return buffer;
}

export function decodeBinaryChunkFrame(bytes: Uint8Array): BinaryChunkFrame {
  if (bytes.byteLength < FIXED_HEADER_BYTES + 1) {
    throw new Error('Binary chunk frame too short');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fileIdLen = view.getUint16(0, false);
  const chunkIndex = view.getUint32(2, false);
  const totalChunks = view.getUint32(6, false);

  const headerTotal = FIXED_HEADER_BYTES + fileIdLen;
  if (fileIdLen === 0 || bytes.byteLength < headerTotal) {
    throw new Error('Malformed binary chunk frame header');
  }

  const fileId = decoder.decode(bytes.subarray(FIXED_HEADER_BYTES, headerTotal));
  const payload = bytes.slice(headerTotal);
  return { fileId, chunkIndex, totalChunks, payload };
}

export interface ChunkAssemblerOptions {
  fileId: string;
  expectedSizeBytes: number;
  expectedSha256: string;
  totalChunks: number;
  maxSizeBytes?: number;
}

export class ChunkAssembler {
  private readonly fileId: string;
  private readonly expectedSizeBytes: number;
  private readonly expectedSha256: string;
  private readonly totalChunks: number;
  private readonly maxSizeBytes: number;
  private readonly chunks: Map<number, Uint8Array> = new Map();
  private receivedBytes = 0;

  constructor(options: ChunkAssemblerOptions) {
    const maxSizeBytes = options.maxSizeBytes ?? MAX_IMAGE_SIZE_BYTES;
    if (
      !Number.isInteger(options.expectedSizeBytes) ||
      options.expectedSizeBytes < 0 ||
      options.expectedSizeBytes > maxSizeBytes
    ) {
      throw new Error(
        `Expected file size ${options.expectedSizeBytes} exceeds allowed limit (${maxSizeBytes})`,
      );
    }
    if (!Number.isInteger(options.totalChunks) || options.totalChunks <= 0) {
      throw new Error('totalChunks must be a positive integer');
    }
    if (!/^[a-fA-F0-9]{64}$/.test(options.expectedSha256)) {
      throw new Error('expectedSha256 must be a valid 64-character hex string');
    }

    this.fileId = options.fileId;
    this.expectedSizeBytes = options.expectedSizeBytes;
    this.expectedSha256 = options.expectedSha256.toLowerCase();
    this.totalChunks = options.totalChunks;
    this.maxSizeBytes = maxSizeBytes;
  }

  addChunk(frame: BinaryChunkFrame): void {
    if (frame.fileId !== this.fileId) {
      throw new Error(`Chunk fileId mismatch: expected ${this.fileId}, got ${frame.fileId}`);
    }
    if (
      !Number.isInteger(frame.chunkIndex) ||
      frame.chunkIndex < 0 ||
      frame.chunkIndex >= this.totalChunks
    ) {
      throw new Error(
        `Chunk index ${frame.chunkIndex} out of valid range [0, ${this.totalChunks - 1}]`,
      );
    }
    if (frame.totalChunks !== this.totalChunks) {
      throw new Error(
        `Chunk totalChunks mismatch: expected ${this.totalChunks}, got ${frame.totalChunks}`,
      );
    }
    if (this.chunks.has(frame.chunkIndex)) {
      return; // Idempotent duplicate chunk
    }
    if (this.receivedBytes + frame.payload.byteLength > this.maxSizeBytes) {
      throw new Error(`Accumulated chunk bytes exceed max size limit (${this.maxSizeBytes})`);
    }
    this.chunks.set(frame.chunkIndex, frame.payload);
    this.receivedBytes += frame.payload.byteLength;
  }

  isComplete(): boolean {
    return this.chunks.size === this.totalChunks;
  }

  async finalize(): Promise<Uint8Array> {
    if (!this.isComplete()) {
      throw new Error(
        `Incomplete chunks for ${this.fileId}: received ${this.chunks.size}/${this.totalChunks}`,
      );
    }
    if (this.receivedBytes !== this.expectedSizeBytes) {
      throw new Error(
        `Byte size mismatch for ${this.fileId}: expected ${this.expectedSizeBytes}, got ${this.receivedBytes}`,
      );
    }

    const assembled = new Uint8Array(this.receivedBytes);
    let offset = 0;
    for (let i = 0; i < this.totalChunks; i++) {
      const part = this.chunks.get(i);
      if (!part) {
        throw new Error(`Missing chunk index ${i} for ${this.fileId}`);
      }
      assembled.set(part, offset);
      offset += part.byteLength;
    }

    const actualSha256 = await sha256Hex(assembled);
    if (!constantTimeEqual(actualSha256, this.expectedSha256)) {
      throw new Error(
        `SHA-256 integrity verification failed for ${this.fileId}: expected ${this.expectedSha256}, got ${actualSha256}`,
      );
    }

    return assembled;
  }
}
