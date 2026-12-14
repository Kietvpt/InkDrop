import React, { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  Loader2,
  Trash2,
  Bot,
} from 'lucide-react';
import type { FolderStreamPublic } from '@inkdrop/protocol';
import type { QueuedNote } from '../capture/imageValidator.js';
import type { SyncProgress } from '../p2p/syncEngine.js';

interface QueueViewProps {
  notes: QueuedNote[];
  streams: FolderStreamPublic[];
  progress: SyncProgress | null;
  isOnline: boolean;
  onSyncNow: () => void;
  onReassignStream: (noteId: string, newStreamId: string) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
}

function getDateKey(iso: string): string {
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? iso.slice(0, 10);
}

export const QueueView: React.FC<QueueViewProps> = ({
  notes,
  streams,
  progress,
  isOnline,
  onSyncNow,
  onReassignStream,
  onDeleteNote,
}) => {
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});

  const pendingCount = notes.filter(
    (n) => n.status === 'PENDING' || n.status === 'SENDING',
  ).length;
  const syncedCount = notes.filter((n) => n.status === 'SYNCED').length;
  const failedCount = notes.filter((n) => n.status === 'FAILED_REJECTED').length;

  const streamNameMap = new Map(streams.map((s) => [s.id, s.name]));

  // Group notes by captured date (newest date first)
  const grouped = new Map<string, QueuedNote[]>();
  for (const note of [...notes].reverse()) {
    const dateKey = note.savedDateFolder || getDateKey(note.capturedAt);
    const list = grouped.get(dateKey) ?? [];
    list.push(note);
    grouped.set(dateKey, list);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-center">
          <div className="font-mono text-lg font-bold text-amber-400">{pendingCount}</div>
          <div className="text-[10px] font-medium text-slate-400">Chờ gửi</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-center">
          <div className="font-mono text-lg font-bold text-emerald-400">{syncedCount}</div>
          <div className="text-[10px] font-medium text-slate-400">Đã đồng bộ</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-center">
          <div className="font-mono text-lg font-bold text-rose-400">{failedCount}</div>
          <div className="text-[10px] font-medium text-slate-400">Cần xử lý</div>
        </div>
      </div>

      {pendingCount > 0 && (
        <button
          type="button"
          onClick={onSyncNow}
          disabled={!isOnline}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/15 py-2.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {isOnline
            ? `Xả hàng đợi FIFO ngay (${pendingCount} ghi chú)`
            : 'Đang chờ PC Online để tự đồng bộ FIFO...'}
        </button>
      )}

      {notes.length === 0 ? (
        <div className="rounded-2xl border border-slate-800/80 bg-slate-900/50 px-5 py-10 text-center text-xs text-slate-400">
          Chưa có ghi chú nào trong hàng đợi hoặc lịch sử. Chụp ảnh từ tab{' '}
          <span className="font-semibold text-slate-200">Luồng</span> để bắt đầu.
        </div>
      ) : (
        Array.from(grouped.entries()).map(([dateKey, items]) => (
          <div key={dateKey} className="space-y-2">
            <div className="px-1 font-mono text-[11px] font-semibold text-slate-400">
              {dateKey}
            </div>
            {items.map((note) => {
              const isActiveProgress = progress?.noteId === note.noteId;
              const pct =
                isActiveProgress && progress.totalChunks > 0
                  ? Math.round((progress.sentChunks / progress.totalChunks) * 100)
                  : 0;
              const selectedNewStream =
                reassignTargets[note.noteId] ?? streams[0]?.id ?? '';

              return (
                <div
                  key={note.noteId}
                  className="rounded-2xl border border-slate-800/90 bg-slate-900/75 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold text-slate-100">
                          {streamNameMap.get(note.streamId) ?? note.streamId}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {note.files.length} trang
                        </span>
                      </div>
                      {note.caption && (
                        <p className="mt-1 truncate text-xs text-slate-300">
                          {note.caption}
                        </p>
                      )}
                      {note.tags.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {note.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-emerald-300"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {note.status === 'PENDING' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                          <Clock className="h-3 w-3" />
                          Chờ PC
                        </span>
                      )}
                      {note.status === 'SENDING' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Đang gửi
                        </span>
                      )}
                      {note.status === 'SYNCED' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Đã lưu PC
                        </span>
                      )}
                      {note.status === 'FAILED_REJECTED' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                          <AlertTriangle className="h-3 w-3" />
                          Bị từ chối
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void onDeleteNote(note.noteId)}
                        aria-label="Xóa ghi chú khỏi lịch sử"
                        className="p-1 text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {isActiveProgress && (
                    <div className="mt-2.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full bg-emerald-400 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {note.pipelineStatus && (
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-indigo-500/15 px-2 py-1 text-[10px] font-medium text-indigo-300">
                      <Bot className="h-3 w-3" />
                      {note.pipelineStatus}
                      {note.pipelineDetail ? ` — ${note.pipelineDetail}` : ''}
                    </div>
                  )}

                  {note.status === 'FAILED_REJECTED' && (
                    <div className="mt-2.5 space-y-2 rounded-xl border border-rose-500/25 bg-rose-500/10 p-2.5">
                      <div className="text-[11px] text-rose-200">
                        Lý do: {note.errorReason ?? 'Luồng thư mục không hợp lệ'}
                      </div>
                      {streams.length > 0 && (
                        <div className="flex gap-2">
                          <select
                            value={selectedNewStream}
                            onChange={(e) =>
                              setReassignTargets((prev) => ({
                                ...prev,
                                [note.noteId]: e.target.value,
                              }))
                            }
                            className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
                          >
                            {streams.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              if (selectedNewStream) {
                                void onReassignStream(note.noteId, selectedNewStream);
                              }
                            }}
                            className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
                          >
                            Gửi lại
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-500">
                    <span>ID: {note.noteId.slice(-8)}</span>
                    <span>{new Date(note.capturedAt).toLocaleTimeString('vi-VN')}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ))
      )}
    </div>
  );
};
