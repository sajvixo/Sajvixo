import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  ImagePlus,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { EnhancePreset, WorkspaceFile } from '../types/workspace';
import { createSafePreviewBlob, formatBytes } from '../utils/archiveSecurity';
import { canEnhanceWorkspaceImage, ENHANCE_PRESETS } from '../utils/imageEnhance';
import { DepthParallaxCanvas } from './DepthParallaxCanvas';

interface LightboxModalProps {
  file: WorkspaceFile | null;
  files: WorkspaceFile[];
  enhancingBusy?: boolean;
  initialDepthMode?: boolean;
  onSelectFile: (fileId: string) => void;
  onClose: () => void;
  onRequestOriginal?: (fileId: string) => void;
  onDownload: (file: WorkspaceFile) => void;
  onEnhanceImage: (file: WorkspaceFile, preset: EnhancePreset) => void;
  onRevertImage: (file: WorkspaceFile) => void;
  onAddToSlideshow: (file: WorkspaceFile) => void;
  onUseAsAudio: (file: WorkspaceFile) => void;
}

export function LightboxModal({
  file,
  files,
  enhancingBusy = false,
  initialDepthMode = false,
  onSelectFile,
  onClose,
  onRequestOriginal,
  onDownload,
  onEnhanceImage,
  onRevertImage,
  onAddToSlideshow,
  onUseAsAudio,
}: LightboxModalProps) {
  const [zoomed, setZoomed] = useState(false);
  const [compareActive, setCompareActive] = useState(false);
  const [depthMode, setDepthMode] = useState(initialDepthMode);
  const [splitPercent, setSplitPercent] = useState(50);

  const currentIdx = useMemo(
    () => (file ? files.findIndex((f) => f.id === file.id) : -1),
    [file, files]
  );

  const originalPreviewUrl = useMemo(() => {
    if (!file?.originalData) return null;
    return URL.createObjectURL(createSafePreviewBlob(file.originalData, file.name, file.mimeType));
  }, [file?.id, file?.originalData, file?.name, file?.mimeType]);

  useEffect(() => {
    return () => {
      if (originalPreviewUrl) URL.revokeObjectURL(originalPreviewUrl);
    };
  }, [originalPreviewUrl]);

  useEffect(() => {
    setZoomed(false);
    setCompareActive(false);
    setSplitPercent(50);
  }, [file?.id]);

  useEffect(() => {
    if (file) {
      setDepthMode(initialDepthMode && file.category === 'image');
    } else {
      setDepthMode(false);
    }
  }, [Boolean(file), initialDepthMode]);

  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && files.length > 1 && currentIdx >= 0) {
        const next = files[(currentIdx + 1) % files.length];
        onSelectFile(next.id);
      } else if (e.key === 'ArrowLeft' && files.length > 1 && currentIdx >= 0) {
        const prev = files[(currentIdx - 1 + files.length) % files.length];
        onSelectFile(prev.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file, files, currentIdx, onClose, onSelectFile]);

  useEffect(() => {
    if (compareActive && file && file.hasOriginal && !file.originalData) {
      onRequestOriginal?.(file.id);
    }
  }, [compareActive, file, onRequestOriginal]);

  const textContent = useMemo(() => {
    if (!file || file.category !== 'text') return '';
    if (file.dataLoaded === false && file.data.byteLength === 0 && file.size > 0) {
      return 'Loading text file from offline storage…';
    }
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(
        file.data.subarray(0, 400_000)
      );
    } catch {
      return 'Unable to decode text file.';
    }
  }, [file]);

  if (!file) return null;

  const enhanceable = canEnhanceWorkspaceImage(file);
  const isEnhanced = Boolean(file.enhancedPreset && (file.hasOriginal || file.originalData));
  const isHydrating = file.dataLoaded === false && !file.blobUrl;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Lightbox preview for ${file.name}`}
      data-testid="workspace-lightbox"
      className="fixed inset-0 z-50 flex flex-col bg-[#0C0B0A]/94 backdrop-blur-xs text-[#FAF8F4]"
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 sm:px-6 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="truncate font-serif text-lg sm:text-xl font-medium">
              {file.name}
            </p>
            {isEnhanced && (
              <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono uppercase bg-[#C29B57]/20 text-[#E3C184] border border-[#C29B57]/40">
                <Sparkles className="h-2.5 w-2.5" />
                {file.enhancedPreset}
              </span>
            )}
          </div>
          <p className="text-xs font-mono text-[#A39B8E] tabular-nums truncate">
            {currentIdx >= 0 ? `${currentIdx + 1} / ${files.length} · ` : ''}
            {file.folderPath || 'Root'} · {formatBytes(file.size)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {file.category === 'image' && (
            <>
              <button
                type="button"
                aria-pressed={depthMode}
                onClick={() => {
                  setDepthMode((d) => {
                    const next = !d;
                    if (next) {
                      setZoomed(false);
                      setCompareActive(false);
                    }
                    return next;
                  });
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  depthMode
                    ? 'border-[#C29B57] bg-[#C29B57] text-[#141311]'
                    : 'border-white/20 bg-white/10 text-[#FAF8F4] hover:bg-white/20'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                3D Depth
              </button>
              <button
                type="button"
                onClick={() => {
                  setDepthMode(false);
                  setZoomed((z) => !z);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium hover:bg-white/20"
              >
                {zoomed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                {zoomed ? 'Fit Screen' : '100%'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onDownload(file)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium hover:bg-white/20"
          >
            <Download className="h-3.5 w-3.5" />
            Download
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Lightbox"
            className="inline-flex items-center gap-1 rounded-lg bg-[#C29B57] px-3 py-1.5 text-xs font-semibold text-[#141311] hover:opacity-90"
          >
            <X className="h-4 w-4" />
            Close
          </button>
        </div>
      </div>

      {/* Main Media Canvas */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center p-4 sm:p-8 overflow-auto">
        {files.length > 1 && currentIdx >= 0 && (
          <button
            type="button"
            onClick={() =>
              onSelectFile(files[(currentIdx - 1 + files.length) % files.length].id)
            }
            aria-label="Previous file"
            className="fixed left-3 sm:left-6 top-1/2 -translate-y-1/2 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white hover:bg-black/80"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}

        {file.category === 'image' && (file.blobUrl || file.thumbnailUrl) && (
          <div className="relative flex items-center justify-center max-h-full max-w-full">
            {depthMode && file.blobUrl ? (
              <DepthParallaxCanvas src={file.blobUrl} alt={file.name} />
            ) : compareActive && originalPreviewUrl && file.blobUrl ? (
              <div className="relative inline-block overflow-hidden rounded-xl border border-white/15 shadow-2xl select-none">
                <img
                  src={file.blobUrl}
                  alt={`${file.name} enhanced`}
                  className="max-h-[68vh] max-w-[85vw] object-contain block"
                />
                <div
                  className="absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
                >
                  <img
                    src={originalPreviewUrl}
                    alt={`${file.name} original`}
                    className="max-h-[68vh] max-w-[85vw] object-contain block"
                  />
                </div>
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#C29B57]"
                  style={{ left: `${splitPercent}%` }}
                />
                <span className="pointer-events-none absolute top-3 left-3 rounded bg-black/75 px-2 py-0.5 text-xs font-mono text-white">
                  Before
                </span>
                <span className="pointer-events-none absolute top-3 right-3 rounded bg-[#9E7B3E] px-2 py-0.5 text-xs font-mono text-white">
                  After
                </span>
                <input
                  type="range"
                  min={5}
                  max={95}
                  value={splitPercent}
                  aria-label="Lightbox before and after comparison slider"
                  onChange={(e) => setSplitPercent(Number(e.target.value))}
                  className="absolute bottom-4 left-1/2 -translate-x-1/2 w-[70%] accent-[#C29B57] cursor-ew-resize"
                />
              </div>
            ) : (
              <img
                src={file.blobUrl || file.thumbnailUrl}
                alt={file.name}
                onClick={() => setZoomed((z) => !z)}
                className={`rounded-xl shadow-2xl ${
                  zoomed
                    ? 'max-w-none cursor-zoom-out'
                    : 'max-h-[70vh] max-w-[86vw] object-contain cursor-zoom-in'
                }`}
              />
            )}
            {isHydrating && (
              <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded bg-black/75 px-2.5 py-1 text-xs font-mono text-white">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C29B57]" />
                Loading full resolution…
              </span>
            )}
          </div>
        )}

        {isHydrating &&
          !(file.category === 'image' && file.thumbnailUrl) &&
          file.category !== 'text' &&
          file.category !== 'other' &&
          file.category !== 'archive' && (
            <div className="flex flex-col items-center justify-center gap-3 text-sm text-[#EDE7DB]">
              <Loader2 className="h-6 w-6 animate-spin text-[#C29B57]" />
              <span>Loading from offline storage…</span>
            </div>
          )}

        {file.category === 'video' && file.blobUrl && (
          <video
            key={file.id}
            src={file.blobUrl}
            controls
            autoPlay
            className="max-h-[72vh] max-w-[88vw] rounded-xl bg-black shadow-2xl"
          />
        )}

        {file.category === 'audio' && file.blobUrl && (
          <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#1B1916] p-8 text-center">
            <Music className="mx-auto h-10 w-10 text-[#C29B57]" />
            <p className="mt-3 font-serif text-2xl">{file.name}</p>
            <audio key={file.id} src={file.blobUrl} controls className="mt-5 w-full" />
            <button
              type="button"
              onClick={() => {
                onUseAsAudio(file);
                onClose();
              }}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#C29B57] px-4 py-2 text-xs font-semibold text-[#141311]"
            >
              <Music className="h-4 w-4" />
              Use as Slideshow Music
            </button>
          </div>
        )}

        {file.category === 'pdf' && file.blobUrl && (
          <iframe
            key={file.id}
            src={file.blobUrl}
            title={`PDF Lightbox ${file.name}`}
            sandbox="allow-scripts allow-downloads"
            referrerPolicy="no-referrer"
            className="h-[74vh] w-[min(90vw,980px)] rounded-xl bg-white"
          />
        )}

        {file.category === 'text' && (
          <pre className="max-h-[74vh] w-[min(90vw,900px)] overflow-auto rounded-xl border border-white/15 bg-[#161412] p-5 text-xs font-mono leading-relaxed text-[#EDE7DB] whitespace-pre-wrap break-words">
            {textContent}
          </pre>
        )}

        {(file.category === 'other' || file.category === 'archive') && (
          <div className="rounded-2xl border border-white/15 bg-[#1B1916] p-8 text-center max-w-sm">
            <FileText className="mx-auto h-9 w-9 text-[#C29B57]" />
            <p className="mt-3 text-sm font-medium">No inline viewer for .{file.extension || 'file'}</p>
            <button
              type="button"
              onClick={() => onDownload(file)}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#C29B57] px-4 py-2 text-xs font-semibold text-[#141311]"
            >
              <Download className="h-4 w-4" />
              Download File
            </button>
          </div>
        )}

        {files.length > 1 && currentIdx >= 0 && (
          <button
            type="button"
            onClick={() => onSelectFile(files[(currentIdx + 1) % files.length].id)}
            aria-label="Next file"
            className="fixed right-3 sm:right-6 top-1/2 -translate-y-1/2 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white hover:bg-black/80"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Bottom Enhancement & Slideshow Dock */}
      {enhanceable && (
        <div className="border-t border-white/10 bg-[#141311] px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D5B272]">
              {enhancingBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Instant Auto-Enhance:
            </span>
            {ENHANCE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={enhancingBusy}
                onClick={() => onEnhanceImage(file, preset.id)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  file.enhancedPreset === preset.id
                    ? 'border-[#C29B57] bg-[#C29B57] text-[#141311]'
                    : 'border-white/15 bg-white/5 text-[#FAF8F4] hover:bg-white/15'
                }`}
              >
                {preset.label}
              </button>
            ))}

            {isEnhanced && originalPreviewUrl && (
              <button
                type="button"
                onClick={() => setCompareActive((c) => !c)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  compareActive
                    ? 'border-[#C29B57] bg-[#C29B57]/25 text-[#F4D8A3]'
                    : 'border-white/20 text-[#FAF8F4] hover:bg-white/10'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                {compareActive ? 'Hide Compare' : 'Before / After'}
              </button>
            )}

            {isEnhanced && (
              <button
                type="button"
                onClick={() => onRevertImage(file)}
                disabled={enhancingBusy}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-[#A39B8E] hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Revert Original
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onAddToSlideshow(file);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#9E7B3E] px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Add to Slideshow
          </button>
        </div>
      )}
    </div>
  );
}
