import React from 'react';
import {
  Camera,
  FolderOpen,
  Sparkles,
  Bot,
  QrCode,
} from 'lucide-react';
import type { FolderStreamPublic } from '@inkdrop/protocol';

interface StreamsViewProps {
  streams: FolderStreamPublic[];
  isPaired: boolean;
  onSelectStreamForCapture: (stream: FolderStreamPublic) => void;
  onGoToPair: () => void;
}

const OCR_LABELS: Record<FolderStreamPublic['ocrMode'], string> = {
  off: 'Ảnh gốc',
  gemini: 'Gemini OCR',
  'ollama-local': 'Local OCR',
};

export const StreamsView: React.FC<StreamsViewProps> = ({
  streams,
  isPaired,
  onSelectStreamForCapture,
  onGoToPair,
}) => {
  if (!isPaired || streams.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-800/80 bg-slate-900/60 px-6 py-10 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
          <FolderOpen className="h-7 w-7" />
        </div>
        <h2 className="text-base font-semibold text-slate-100">
          {isPaired ? 'Chưa có Luồng Thư Mục nào từ PC' : 'Chưa ghép đôi với PC Node'}
        </h2>
        <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-slate-400">
          {isPaired
            ? 'Hãy mở ít nhất 1 Luồng thư mục trên PC Web GUI (127.0.0.1:8787) và kết nối P2P để tự đồng bộ về đây.'
            : 'Ghép đôi với PC Node (quét QR hoặc nhập mã 8 số tại 127.0.0.1:8787) để tự đồng bộ danh sách thư mục dự án.'}
        </p>
        {!isPaired && (
          <div className="mt-5 flex w-full max-w-xs flex-col gap-2.5">
            <button
              type="button"
              onClick={onGoToPair}
              className="flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-semibold text-slate-950 transition active:scale-[0.98] hover:bg-emerald-400"
            >
              <QrCode className="h-4 w-4" />
              Ghép đôi PC ngay
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-0.5">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Luồng Dự Án ({streams.length})
          </h2>
          <p className="text-[11px] text-slate-500">
            Chạm vào dự án để mở Camera chụp 1 phát
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3">
        {streams.map((stream) => (
          <button
            key={stream.id}
            type="button"
            onClick={() => onSelectStreamForCapture(stream)}
            className="group flex w-full items-center justify-between rounded-2xl border border-slate-800/90 bg-slate-900/75 p-4 text-left transition active:scale-[0.985] hover:border-emerald-500/40 hover:bg-slate-900"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/10"
                style={{ backgroundColor: `${stream.color}22`, color: stream.color }}
              >
                <FolderOpen className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-slate-100">
                  {stream.name}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                    <Sparkles className="h-2.5 w-2.5 text-indigo-400" />
                    {OCR_LABELS[stream.ocrMode]}
                  </span>
                  {stream.agentTriggerEnabled && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <Bot className="h-2.5 w-2.5" />
                      Plan-Only Agent
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="ml-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 transition group-hover:bg-emerald-500 group-hover:text-slate-950">
              <Camera className="h-5 w-5" />
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
