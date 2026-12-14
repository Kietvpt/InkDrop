import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type {
  AgentTriggerPayload,
  AgentTriggerResult,
  IAgentTrigger,
} from '@inkdrop/protocol';
import { atomicWriteJson } from '../config/store.js';
import { defaultWindowsToastNotifier, type ToastNotifier } from './windowsToast.js';

export type CliExecRunner = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<{ ok: boolean; detail: string }>;

export interface InboxTicket {
  noteId: string;
  streamId: string;
  streamName: string;
  markdownPath: string;
  imagePaths: string[];
  mode: 'plan-only' | 'inbox-only';
  status: 'UNREAD' | 'READ' | 'DONE';
  prompt: string;
  createdAt: string;
}

export interface AevumInboxAgentTriggerOptions {
  cliCommand?: string;
  cliRunner?: CliExecRunner;
  toastEnabled?: boolean;
  toastNotifier?: ToastNotifier;
}

export function buildPlanOnlyPrompt(payload: AgentTriggerPayload): string {
  const imagesList = payload.imagePaths.join(', ');
  return [
    `[InkDrop Plan-Only Safe Mode]`,
    `Sir vừa gửi ghi chú viết tay mới cho dự án "${payload.streamName}" (noteId: ${payload.noteId}).`,
    `- File Markdown: ${payload.markdownPath}`,
    `- Ảnh gốc: ${imagesList}`,
    `Yêu cầu (CHẾ ĐỘ PLAN-ONLY AN TOÀN): Hãy đọc kỹ ghi chú, đối chiếu kiến trúc dự án hiện tại, lập đặc tả & kế hoạch triển khai (01_spec.md / 03_plan.md) cùng các câu hỏi làm rõ — sau đó DỪNG CHỜ SIR DUYỆT. Tuyệt đối không tự sửa mã nguồn.`,
  ].join('\n');
}

const defaultSafeCliRunner: CliExecRunner = async (
  command: string,
  args: string[],
  cwd: string,
) => {
  return new Promise((resolve) => {
    // Red Line #10: Strictly execFile with shell: false to prevent command injection
    execFile(
      command,
      args,
      { cwd, shell: false, timeout: 15_000, windowsHide: true },
      (err) => {
        if (err) {
          resolve({ ok: false, detail: `CLI hook failed: ${err.message}` });
          return;
        }
        resolve({ ok: true, detail: `Dispatched safely via ${command}` });
      },
    );
  });
};

function validateSafeWorkspacePath(rawWorkspacePath: string): string {
  if (!rawWorkspacePath || !rawWorkspacePath.trim()) {
    throw new Error('Unsafe projectWorkspacePath: empty path rejected');
  }
  if (
    rawWorkspacePath.includes('..') ||
    rawWorkspacePath.includes('\0')
  ) {
    throw new Error(
      `Unsafe projectWorkspacePath rejected (path traversal detected): ${rawWorkspacePath}`,
    );
  }
  const resolved = path.resolve(rawWorkspacePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Project workspace directory does not exist: ${resolved}`);
  }
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Unsafe projectWorkspacePath: must be a real directory`);
  }
  return fs.realpathSync(resolved);
}

export class AevumInboxAgentTrigger implements IAgentTrigger {
  readonly id = 'aevum-inbox-plan-only';
  private readonly cliCommand: string | undefined;
  private readonly cliRunner: CliExecRunner;
  private readonly toastEnabled: boolean;
  private readonly toastNotifier: ToastNotifier;

  constructor(options: AevumInboxAgentTriggerOptions = {}) {
    this.cliCommand = options.cliCommand?.trim() || undefined;
    this.cliRunner = options.cliRunner ?? defaultSafeCliRunner;
    this.toastEnabled = options.toastEnabled ?? true;
    this.toastNotifier = options.toastNotifier ?? defaultWindowsToastNotifier;
  }

  async trigger(payload: AgentTriggerPayload): Promise<AgentTriggerResult> {
    const workspaceRoot = validateSafeWorkspacePath(payload.projectWorkspacePath);
    const mode = payload.mode === 'inbox-only' ? 'inbox-only' : 'plan-only';
    const prompt = buildPlanOnlyPrompt({ ...payload, mode });

    // Layer 1: Atomic idempotent Aevum Project Inbox (.aevum/inkdrop_inbox.json)
    const aevumDir = path.join(workspaceRoot, '.aevum');
    const inboxPath = path.join(aevumDir, 'inkdrop_inbox.json');
    fs.mkdirSync(aevumDir, { recursive: true });

    let existingTickets: InboxTicket[] = [];
    if (fs.existsSync(inboxPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(inboxPath, 'utf8'));
        if (Array.isArray(parsed)) {
          existingTickets = parsed as InboxTicket[];
        }
      } catch {
        existingTickets = [];
      }
    }

    // Idempotent deduplication by noteId (Red Line #8)
    const alreadyExists = existingTickets.some((t) => t.noteId === payload.noteId);
    if (alreadyExists) {
      return {
        triggered: true,
        mode,
        detail: `Duplicate noteId ${payload.noteId} already present in Aevum inbox`,
      };
    }

    const ticket: InboxTicket = {
      noteId: payload.noteId,
      streamId: payload.streamId,
      streamName: payload.streamName,
      markdownPath: payload.markdownPath,
      imagePaths: payload.imagePaths,
      mode,
      status: 'UNREAD',
      prompt,
      createdAt: new Date().toISOString(),
    };
    existingTickets.unshift(ticket);
    atomicWriteJson(inboxPath, existingTickets);

    const details: string[] = [`Inbox ticket written to ${inboxPath}`];

    // Layer 2: Safe Plan-Only CLI Hook (ONLY in plan-only mode when command is configured)
    if (mode === 'plan-only' && this.cliCommand) {
      if (/[;&|`$<>]/.test(this.cliCommand)) {
        throw new Error('Unsafe shell characters in CLI command rejected');
      }
      const cliResult = await this.cliRunner(
        this.cliCommand,
        ['--mode', 'plan-only', '--prompt', prompt],
        workspaceRoot,
      );
      details.push(cliResult.detail);
    }

    // Layer 3: Windows Toast Notification (best-effort)
    if (this.toastEnabled) {
      await this.toastNotifier(
        `InkDrop: Note mới cho ${payload.streamName}`,
        mode === 'plan-only'
          ? 'Đã lưu & gửi yêu cầu lập kế hoạch (Plan-Only) tới Agent'
          : 'Đã lưu & ghi phiếu vào Aevum Inbox',
      ).catch(() => {});
    }

    return {
      triggered: true,
      mode,
      detail: details.join(' | '),
    };
  }
}
