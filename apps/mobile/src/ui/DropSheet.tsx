import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ImagePlus,
  Send,
  CloudOff,
  X,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import { MAX_FILES_PER_NOTE, type FolderStreamPublic } from '@inkdrop/protocol';
import {
  readBrowserFiles,
  revokeStagedPreviews,
  stagedToCaptureInputs,
  type StagedPhoto,
} from '../capture/cameraCapture.js';
import { prepareCapturedNote, type QueuedNote } from '../capture/imageValidator.js';

interface DropSheetProps {
  stream: FolderStreamPublic | null;
  isOnline: boolean;
  onClose: () => void;
  onDropNote: (note: QueuedNote) => Promise<void>;
}

const QUICK_TAGS = ['#idea', '#bug', '#urgent', '#architecture', '#plan'];

function formatKb(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const DropSheet: React.FC<DropSheetProps> = ({
  stream,
  isOnline,
  onClose,
  onDropNote,
}) => {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const [photos, setPhotos] = useState<StagedPhoto[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [caption, setCaption] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    return () => {
      revokeStagedPreviews(photos);
    };
  }, [photos]);

  if (!stream) return null;

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    try {
      const added = await readBrowserFiles(fileList);
      setPhotos((prev) => {
        const merged = [...prev, ...added];
        if (merged.length > MAX_FILES_PER_NOTE) {
          setError(`Tối đa ${MAX_FILES_PER_NOTE} trang cho mỗi ghi chú.`);
          return merged.slice(0, MAX_FILES_PER_NOTE);
        }
        return merged;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không đọc được file ảnh');
    }
  };

  const handleRemovePhoto = (id: string) => {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) revokeStagedPreviews([target]);
      return prev.filter((p) => p.id !== id);
    });
  };

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  const handleDrop = async () => {
    if (photos.length === 0) {
      setError('Vui lòng chụp hoặc chọn ít nhất 1 ảnh trang vở.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const prepared = await prepareCapturedNote({
        streamId: stream.id,
        files: stagedToCaptureInputs(photos),
        tags: selectedTags,
        caption,
      });
      await onDropNote(prepared);
      revokeStagedPreviews(photos);
      setPhotos([]);
      setSelectedTags([]);
      setCaption('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ảnh không hợp lệ');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Chụp ghi chú cho ${stream.name}`}
    >
      <div
        className="w-full max-w-md rounded-t-3xl border-t border-slate-800 bg-[#0d1322] px-5 pt-4 shadow-2xl"
        style={{ paddingBottom: 'calc(1.5rem + var(--inkdrop-safe-bottom))' }}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-700" />

        <div className="flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-emerald-400">
              Drop vào luồng
            </div>
            <h3 className="text-base font-semibold text-slate-100">{stream.name}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-800/80 text-slate-400 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => cameraInputRef.current?.click()}
            className="flex items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 py-3 text-sm font-semibold text-emerald-300 transition active:scale-[0.98] hover:bg-emerald-500/25"
          >
            <Camera className="h-4 w-4" />
            Mở Camera
          </button>
          <button
            type="button"
            onClick={() => galleryInputRef.current?.click()}
            className="flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800/80 py-3 text-sm font-medium text-slate-200 transition active:scale-[0.98] hover:bg-slate-800"
          >
            <ImagePlus className="h-4 w-4 text-slate-400" />
            Thư viện ảnh
          </button>
        </div>

        {photos.length > 0 && (
          <div className="mt-3.5 flex gap-2.5 overflow-x-auto pb-1">
            {photos.map((photo, idx) => (
              <div
                key={photo.id}
                className="relative h-24 w-20 shrink-0 overflow-hidden rounded-xl border border-slate-700 bg-slate-900"
              >
                <img
                  src={photo.previewUrl}
                  alt={`Trang ${idx + 1}`}
                  className="h-full w-full object-cover"
                />
                <span className="absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] text-slate-200">
                  #{idx + 1} · {formatKb(photo.sizeBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemovePhoto(photo.id)}
                  aria-label={`Xóa trang ${idx + 1}`}
                  className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/75 text-rose-400 hover:bg-rose-500 hover:text-white"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="mt-4">
          <div className="mb-1.5 text-[11px] font-medium text-slate-400">
            Gắn thẻ nhanh
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_TAGS.map((tag) => {
              const active = selectedTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3.5">
          <input
            type="text"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Ghi chú ngắn cho Agent (tùy chọn)..."
            className="w-full rounded-xl border border-slate-800 bg-slate-900/90 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
          />
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          disabled={submitting || photos.length === 0}
          onClick={() => void handleDrop()}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 py-3.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-45 hover:bg-emerald-400"
        >
          {isOnline ? <Send className="h-4 w-4" /> : <CloudOff className="h-4 w-4" />}
          {submitting
            ? 'Đang đóng gói SHA-256...'
            : isOnline
              ? `Drop thẳng PC (${photos.length} trang)`
              : `Lưu hàng đợi Offline (${photos.length} trang)`}
        </button>
      </div>
    </div>
  );
};
