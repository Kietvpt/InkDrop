import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  MAX_FILES_PER_NOTE,
  MAX_IMAGE_SIZE_BYTES,
  type NoteAckStatus,
  type OcrResult,
  detectImageMagicBytes,
  sanitizeIdSegment,
} from '@inkdrop/protocol';
import { PcNodeStore, atomicWriteJson } from '../config/store.js';

export interface SaveNoteFileInput {
  fileId: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface SaveNoteInput {
  noteId: string;
  streamId: string;
  capturedAt: string;
  sourceDevice: string;
  tags?: string[];
  caption?: string;
  files: SaveNoteFileInput[];
}

export interface SaveNoteResult {
  status: NoteAckStatus;
  savedDateFolder?: string;
  savedImagePaths?: string[];
  savedMarkdownPath?: string;
  reason?: string;
}

interface StreamIndexEntry {
  noteId: string;
  savedDateFolder: string;
  savedImagePaths: string[];
  savedMarkdownPath: string;
  syncedAt: string;
}

type StreamIndexMap = Record<string, StreamIndexEntry>;

const ISO_DATE_TIME_PREFIX = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})/;

function parseCapturedDateAndTime(capturedAt: string): { dateFolder: string; timePrefix: string } | null {
  if (capturedAt.includes('..') || capturedAt.includes('/') || capturedAt.includes('\\') || capturedAt.includes('\0')) {
    return null;
  }
  const match = ISO_DATE_TIME_PREFIX.exec(capturedAt);
  if (!match) {
    return null;
  }
  const dateFolder = match[1]!;
  const hh = match[2]!;
  const mm = match[3]!;
  const ss = match[4]!;

  // Verify calendar validity
  const [y, m, d] = dateFolder.split('-').map(Number);
  const check = new Date(Date.UTC(y!, m! - 1, d!));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m! - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  if (Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) {
    return null;
  }

  return { dateFolder, timePrefix: `${hh}${mm}${ss}` };
}

function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  const normalizedRoot = path.resolve(rootPath);
  const normalizedCandidate = path.resolve(candidatePath);
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;

  if (process.platform === 'win32') {
    const lowRoot = rootWithSep.toLowerCase();
    const lowCand = normalizedCandidate.toLowerCase();
    return lowCand === normalizedRoot.toLowerCase() || lowCand.startsWith(lowRoot);
  }
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(rootWithSep);
}

function atomicWriteBuffer(destPath: string, bytes: Uint8Array | string): void {
  const dir = path.dirname(destPath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(destPath)}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  if (typeof bytes === 'string') {
    fs.writeFileSync(tmpPath, bytes, 'utf8');
  } else {
    fs.writeFileSync(tmpPath, bytes);
  }
  fs.renameSync(tmpPath, destPath);
}

function escapeYamlString(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

export class NoteStorageEngine {
  constructor(private readonly store: PcNodeStore) {}

  async saveNote(input: SaveNoteInput): Promise<SaveNoteResult> {
    // 1. Validate streamId against path traversal & registered streams
    if (
      !input.streamId ||
      input.streamId.includes('..') ||
      input.streamId.includes('/') ||
      input.streamId.includes('\\') ||
      input.streamId.includes('\0')
    ) {
      return { status: 'REJECTED', reason: 'Unsafe streamId rejected' };
    }

    let safeStreamId: string;
    try {
      safeStreamId = sanitizeIdSegment(input.streamId);
    } catch {
      return { status: 'REJECTED', reason: 'Invalid streamId format' };
    }

    const stream = this.store.getStream(safeStreamId);
    if (!stream) {
      return { status: 'REJECTED', reason: `Unknown folder stream: ${safeStreamId}` };
    }

    // 2. Validate noteId
    let safeNoteId: string;
    try {
      safeNoteId = sanitizeIdSegment(input.noteId);
    } catch {
      return { status: 'REJECTED', reason: 'Unsafe noteId rejected' };
    }

    // 3. Validate capturedAt -> YYYY-MM-DD & HHmmss
    const parsedTime = parseCapturedDateAndTime(input.capturedAt);
    if (!parsedTime) {
      return { status: 'REJECTED', reason: 'Invalid capturedAt ISO timestamp' };
    }

    // 4. Validate files count, sizes, and Magic Bytes BEFORE writing anything
    if (!Array.isArray(input.files) || input.files.length === 0) {
      return { status: 'REJECTED', reason: 'Note must contain at least one image file' };
    }
    if (input.files.length > MAX_FILES_PER_NOTE) {
      return {
        status: 'REJECTED',
        reason: `Too many files (${input.files.length} > max ${MAX_FILES_PER_NOTE})`,
      };
    }

    const validatedFiles: Array<{ ext: string; bytes: Uint8Array }> = [];
    for (const file of input.files) {
      if (file.bytes.byteLength === 0) {
        return { status: 'REJECTED', reason: `Empty file payload: ${file.fileId}` };
      }
      if (file.bytes.byteLength > MAX_IMAGE_SIZE_BYTES) {
        return {
          status: 'REJECTED',
          reason: `File ${file.fileId} exceeds 20 MB limit (${file.bytes.byteLength} bytes)`,
        };
      }
      const detected = detectImageMagicBytes(file.bytes);
      if (!detected) {
        return {
          status: 'REJECTED',
          reason: `Unsupported or spoofed image magic bytes for file ${file.fileId}`,
        };
      }
      validatedFiles.push({ ext: detected.ext, bytes: file.bytes });
    }

    // 5. Ensure StreamRoot exists and resolve canonical realpath
    const streamRoot = path.resolve(stream.targetPath);
    fs.mkdirSync(streamRoot, { recursive: true });
    const realStreamRoot = fs.realpathSync(streamRoot);

    // 6. Check per-stream .inkdrop-index.json for idempotent deduplication
    const indexPath = path.join(realStreamRoot, '.inkdrop-index.json');
    const index = this.readStreamIndex(indexPath);
    const existing = index[safeNoteId];
    if (existing) {
      return {
        status: 'DUPLICATE_IGNORED',
        savedDateFolder: existing.savedDateFolder,
        savedImagePaths: existing.savedImagePaths,
        savedMarkdownPath: existing.savedMarkdownPath,
      };
    }

    // 7. Strict Path Traversal & Symlink/Junction containment check for <StreamRoot>/<YYYY-MM-DD>
    const dateDirCandidate = path.resolve(realStreamRoot, parsedTime.dateFolder);
    if (!isPathInsideRoot(realStreamRoot, dateDirCandidate)) {
      return { status: 'REJECTED', reason: 'Resolved date directory escapes stream root' };
    }

    if (fs.existsSync(dateDirCandidate)) {
      const lstat = fs.lstatSync(dateDirCandidate);
      if (lstat.isSymbolicLink()) {
        return { status: 'REJECTED', reason: 'Symlink/junction date directory rejected' };
      }
      const realDateDir = fs.realpathSync(dateDirCandidate);
      if (!isPathInsideRoot(realStreamRoot, realDateDir)) {
        return { status: 'REJECTED', reason: 'Date directory realpath escapes stream root' };
      }
    } else {
      fs.mkdirSync(dateDirCandidate, { recursive: true });
    }

    const verifiedDateDir = fs.realpathSync(dateDirCandidate);
    if (!isPathInsideRoot(realStreamRoot, verifiedDateDir)) {
      return { status: 'REJECTED', reason: 'Verified date directory escapes stream root' };
    }

    // 8. Build safe filenames and write images atomically (.tmp -> rename)
    const shortId = safeNoteId.slice(0, 8);
    const basePrefix = `${parsedTime.timePrefix}_${shortId}`;
    const savedImagePaths: string[] = [];
    const relativeImageNames: string[] = [];

    for (let i = 0; i < validatedFiles.length; i++) {
      const vf = validatedFiles[i]!;
      const suffix = validatedFiles.length === 1 ? 'note' : `multi_p${i + 1}`;
      const filename = `${basePrefix}_${suffix}.${vf.ext}`;
      const destPath = path.resolve(verifiedDateDir, filename);

      if (!isPathInsideRoot(realStreamRoot, destPath)) {
        return { status: 'REJECTED', reason: 'Destination image path escapes stream root' };
      }

      atomicWriteBuffer(destPath, vf.bytes);
      savedImagePaths.push(destPath);
      relativeImageNames.push(`./${filename}`);
    }

    // 9. Write companion Markdown wrapper atomically (.tmp -> rename)
    const syncedAt = new Date().toISOString();
    const mdFilename = `${basePrefix}_${validatedFiles.length === 1 ? 'note' : 'multi'}.md`;
    const mdPath = path.resolve(verifiedDateDir, mdFilename);
    if (!isPathInsideRoot(realStreamRoot, mdPath)) {
      return { status: 'REJECTED', reason: 'Destination markdown path escapes stream root' };
    }

    const tags = (input.tags ?? []).map((t) => `"${escapeYamlString(t)}"`).join(', ');
    const imagesYaml = relativeImageNames.map((r) => `  - "${r}"`).join('\n');
    const mdContent = [
      '---',
      `noteId: "${escapeYamlString(safeNoteId)}"`,
      `streamId: "${escapeYamlString(stream.id)}"`,
      `streamName: "${escapeYamlString(stream.name)}"`,
      `capturedAt: "${escapeYamlString(input.capturedAt)}"`,
      `syncedAt: "${syncedAt}"`,
      `sourceDevice: "${escapeYamlString(input.sourceDevice)}"`,
      `tags: [${tags}]`,
      `ocrProvider: "${stream.ocrMode}"`,
      'status: "saved"',
      'images:',
      imagesYaml,
      '---',
      '',
      `# InkDrop Note — ${parsedTime.dateFolder} ${parsedTime.timePrefix.slice(0, 2)}:${parsedTime.timePrefix.slice(2, 4)}`,
      '',
      ...(input.caption ? [`> ${input.caption}`, ''] : []),
      '## Attached Handwritten Pages',
      ...relativeImageNames.map((rel, idx) => `- Page ${idx + 1}: ![Page ${idx + 1}](${rel})`),
      '',
    ].join('\n');

    atomicWriteBuffer(mdPath, mdContent);

    // 10. Persist idempotency ledger (.inkdrop-index.json) atomically
    index[safeNoteId] = {
      noteId: safeNoteId,
      savedDateFolder: parsedTime.dateFolder,
      savedImagePaths,
      savedMarkdownPath: mdPath,
      syncedAt,
    };
    atomicWriteJson(indexPath, index);

    // 11. Record in PC Node recent notes feed
    this.store.recordRecentNote({
      noteId: safeNoteId,
      streamId: stream.id,
      streamName: stream.name,
      capturedAt: input.capturedAt,
      syncedAt,
      savedDateFolder: parsedTime.dateFolder,
      savedFiles: [...savedImagePaths, mdPath].map((p) => path.basename(p)),
      sourceDevice: input.sourceDevice,
      tags: input.tags ?? [],
      ...(input.caption ? { caption: input.caption } : {}),
      status: 'SAVED',
    });

    return {
      status: 'SAVED',
      savedDateFolder: parsedTime.dateFolder,
      savedImagePaths,
      savedMarkdownPath: mdPath,
    };
  }

  /**
   * Red Line #9: Atomically enriches the companion Markdown file with OCR results
   * while preserving YAML frontmatter metadata and original handwritten image links.
   */
  updateNoteMarkdownWithOcr(
    streamId: string,
    mdPath: string,
    ocrResult: OcrResult,
    statusLabel: 'ocr_done' | 'agent_triggered' = 'ocr_done',
  ): void {
    const stream = this.store.getStream(streamId);
    if (!stream) {
      throw new Error(`Unknown folder stream: ${streamId}`);
    }
    const realStreamRoot = fs.realpathSync(path.resolve(stream.targetPath));
    const resolvedMd = path.resolve(mdPath);
    if (!isPathInsideRoot(realStreamRoot, resolvedMd) || !fs.existsSync(resolvedMd)) {
      throw new Error('Markdown path is outside stream root or missing');
    }

    const existing = fs.readFileSync(resolvedMd, 'utf8');
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(existing);
    let frontmatter = fmMatch?.[1] ?? '';
    const originalBody = fmMatch?.[2] ?? existing;

    frontmatter = frontmatter
      .replace(/^ocrProvider:.*$/m, `ocrProvider: "${escapeYamlString(ocrResult.providerName)}"`)
      .replace(/^status:.*$/m, `status: "${escapeYamlString(statusLabel)}"`);

    const pagesIdx = originalBody.indexOf('## Attached Handwritten Pages');
    const attachedSection =
      pagesIdx >= 0 ? originalBody.slice(pagesIdx).trim() : '';

    const taskBlock =
      ocrResult.detectedTasks.length > 0
        ? [
            '## Công việc phát hiện (Detected Tasks)',
            ...ocrResult.detectedTasks.map((t) => `- [ ] ${t}`),
            '',
          ]
        : [];

    const enriched = [
      '---',
      frontmatter,
      '---',
      '',
      `# ${ocrResult.title}`,
      '',
      `> [!NOTE]`,
      `> Được chuyển tự động từ ảnh viết tay bởi **InkDrop** (\`${ocrResult.providerName}\`, ${ocrResult.durationMs}ms). Ảnh gốc đính kèm bên dưới để đối chiếu.`,
      '',
      '## Nội dung trích xuất',
      ocrResult.markdownBody,
      '',
      ...taskBlock,
      ...(attachedSection ? [attachedSection, ''] : []),
    ].join('\n');

    atomicWriteBuffer(resolvedMd, enriched);
  }

  updateNoteMarkdownStatus(
    streamId: string,
    mdPath: string,
    statusLabel: 'saved' | 'ocr_done' | 'agent_triggered' | 'plan_ready',
  ): void {
    const stream = this.store.getStream(streamId);
    if (!stream) return;
    const realStreamRoot = fs.realpathSync(path.resolve(stream.targetPath));
    const resolvedMd = path.resolve(mdPath);
    if (!isPathInsideRoot(realStreamRoot, resolvedMd) || !fs.existsSync(resolvedMd)) {
      return;
    }
    const existing = fs.readFileSync(resolvedMd, 'utf8');
    const updated = existing.replace(
      /^status:.*$/m,
      `status: "${escapeYamlString(statusLabel)}"`,
    );
    if (updated !== existing) {
      atomicWriteBuffer(resolvedMd, updated);
    }
  }

  private readStreamIndex(indexPath: string): StreamIndexMap {
    if (!fs.existsSync(indexPath)) {
      return {};
    }
    try {
      return JSON.parse(fs.readFileSync(indexPath, 'utf8')) as StreamIndexMap;
    } catch {
      return {};
    }
  }
}
