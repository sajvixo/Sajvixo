import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Expand,
  FileCode2,
  FileText,
  Film,
  ImagePlus,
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

interface MediaPreviewerProps {
  file: WorkspaceFile | null;
  enhancingBusy?: boolean;
  onClose: () => void;
  onOpenLightbox: (file: WorkspaceFile) => void;
  onRequestOriginal?: (fileId: string) => void;
  onDownload: (file: WorkspaceFile) => void;
  onEnhanceImage: (file: WorkspaceFile, preset: EnhancePreset) => void;
  onRevertImage: (file: WorkspaceFile) => void;
  onAddToSlideshow: (file: WorkspaceFile) => void;
  onUseAsAudio: (file: WorkspaceFile) => void;
}

export function MediaPreviewer({
  file,
  enhancingBusy = false,
  onClose,
  onOpenLightbox,
  onRequestOriginal,
  onDownload,
  onEnhanceImage,
  onRevertImage,
  onAddToSlideshow,
  onUseAsAudio,
}: MediaPreviewerProps) {
  const [zoomed, setZoomed] = useState(false);
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [videoError, setVideoError] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [prettyJson, setPrettyJson] = useState(true);
  const [copied, setCopied] = useState(false);
  const [compareActive, setCompareActive] = useState(false);
  const [splitPercent, setSplitPercent] = useState(50);

  useEffect(() => {
    setZoomed(false);
    setImageDims(null);
    setVideoError(false);
    setAudioError(false);
    setCopied(false);
    setCompareActive(false);
    setSplitPercent(50);
  }, [file?.id]);

  // Ephemeral Blob URL for original image pixels when enhanced so user can compare Before/After
  const originalPreviewUrl = useMemo(() => {
    if (!file?.originalData) return null;
    return URL.createObjectURL(createSafePreviewBlob(file.originalData, file.name, file.mimeType));
  }, [file?.id, file?.originalData, file?.name, file?.mimeType]);

  useEffect(() => {
    return () => {
      if (originalPreviewUrl) URL.revokeObjectURL(originalPreviewUrl);
    };
  }, [originalPreviewUrl]);

  // Load backup original pixels from IndexedDB only when user enables Before/After comparison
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
      const slice = file.data.subarray(0, 400_000);
      const raw = new TextDecoder('utf-8', { fatal: false }).decode(slice);
      if (file.extension === 'json' && prettyJson) {
        try {
          return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          return raw;
        }
      }
      return raw;
    } catch {
      return 'Unable to decode text file.';
    }
  }, [file, prettyJson]);

  if (!file) {
    return (
      <div
        data-testid="media-previewer-empty"
        className="flex h-full min-h-[300px] flex-col items-center justify-center rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/80 dark:bg-[#1B1916] p-8 text-center"
      >
        <p className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
          Select a file to inspect
        </p>
        <p className="mt-2 max-w-xs text-xs leading-relaxed text-[#6B655D] dark:text-[#A39B8E]">
          Click any extracted image, video, audio track, PDF, or text file to preview it side by
          side, or double-click to open the full Lightbox.
        </p>
      </div>
    );
  }

  const enhanceable = canEnhanceWorkspaceImage(file);
  const isEnhanced = Boolean(file.enhancedPreset && (file.hasOriginal || file.originalData));
  const isHydrating = file.dataLoaded === false && !file.blobUrl;

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(textContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <aside
      aria-label="File preview panel"
      data-testid="media-previewer"
      className="flex flex-col rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] overflow-hidden shadow-xs"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[#E5DFD3] dark:border-[#2C2924] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-sm font-semibold text-[#181715] dark:text-[#F4F0E8]">
              {file.name}
            </h3>
            {isEnhanced && (
              <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono uppercase bg-[#F3EFE6] dark:bg-[#2A241A] text-[#8C6B32] dark:text-[#C29B57] shrink-0">
                <Sparkles className="h-2.5 w-2.5" />
                Enhanced
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#6B655D] dark:text-[#A39B8E] font-mono tabular-nums">
            <span>{(file.extension || 'file').toUpperCase()}</span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(file.size)}</span>
            {imageDims && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {imageDims.w}×{imageDims.h}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onOpenLightbox(file)}
            aria-label="Open Lightbox popup"
            title="Expand in Lightbox popup"
            className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] px-2 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors"
          >
            <Expand className="h-3 w-3" />
            Lightbox
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="rounded-lg p-1.5 text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Preview Stage */}
      <div className="relative bg-[#F5F1E9] dark:bg-[#141311] p-3.5 min-h-[240px] max-h-[360px] overflow-auto flex items-center justify-center">
        {file.category === 'image' && (file.blobUrl || file.thumbnailUrl) && (
          <div className="relative w-full flex items-center justify-center">
            {compareActive && originalPreviewUrl && file.blobUrl ? (
              <div className="relative inline-block max-w-full overflow-hidden rounded-lg shadow-xs select-none">
                <img
                  src={file.blobUrl}
                  alt={`${file.name} enhanced`}
                  className="max-h-[320px] max-w-full object-contain block"
                />
                <div
                  className="absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
                >
                  <img
                    src={originalPreviewUrl}
                    alt={`${file.name} original`}
                    className="max-h-[320px] max-w-full object-contain block"
                  />
                </div>
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#C29B57] shadow"
                  style={{ left: `${splitPercent}%` }}
                />
                <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-mono text-white">
                  Before
                </span>
                <span className="pointer-events-none absolute top-2 right-2 rounded bg-[#9E7B3E]/90 px-1.5 py-0.5 text-[10px] font-mono text-white">
                  After
                </span>
                <input
                  type="range"
                  min={5}
                  max={95}
                  value={splitPercent}
                  aria-label="Before and after comparison slider"
                  onChange={(e) => setSplitPercent(Number(e.target.value))}
                  className="absolute bottom-2 left-1/2 -translate-x-1/2 w-[78%] accent-[#C29B57] cursor-ew-resize"
                />
              </div>
            ) : (
              <img
                src={file.blobUrl || file.thumbnailUrl}
                alt={file.name}
                onLoad={(e) => {
                  if (!file.blobUrl) return;
                  const target = e.currentTarget;
                  setImageDims({ w: target.naturalWidth, h: target.naturalHeight });
                }}
                onDoubleClick={() => onOpenLightbox(file)}
                className={`rounded-lg shadow-xs transition-transform ${
                  zoomed
                    ? 'max-w-none cursor-zoom-out'
                    : 'max-h-[320px] max-w-full object-contain cursor-zoom-in'
                }`}
                onClick={() => setZoomed((z) => !z)}
              />
            )}
            {isHydrating && (
              <span className="pointer-events-none absolute bottom-2 right-2 inline-flex items-center gap-1 rounded bg-black/65 px-2 py-0.5 text-[10px] font-mono text-white">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading full size
              </span>
            )}
          </div>
        )}

        {isHydrating &&
          !(file.category === 'image' && file.thumbnailUrl) &&
          file.category !== 'text' &&
          file.category !== 'other' &&
          file.category !== 'archive' && (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-[#6B655D] dark:text-[#A39B8E]">
              <Loader2 className="h-5 w-5 animate-spin text-[#9E7B3E] dark:text-[#C29B57]" />
              <span>Loading from offline storage…</span>
            </div>
          )}

        {file.category === 'video' && file.blobUrl && (
          <div className="w-full">
            {!videoError ? (
              <video
                key={file.id}
                src={file.blobUrl}
                controls
                className="w-full max-h-[320px] rounded-lg bg-black"
                onError={() => setVideoError(true)}
              />
            ) : (
              <div className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] p-6 text-center">
                <Film className="mx-auto h-7 w-7 text-[#8C6B32]" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
                  Codec not supported in this browser
                </p>
                <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
                  Download the video file below to open it with your system media player.
                </p>
              </div>
            )}
          </div>
        )}

        {file.category === 'audio' && file.blobUrl && (
          <div className="w-full max-w-md rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] p-5 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#F3EFE6] dark:bg-[#2A2620] text-[#8C6B32] dark:text-[#C29B57]">
              <Music className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-medium text-[#181715] dark:text-[#F4F0E8] truncate">
              {file.name}
            </p>
            {!audioError ? (
              <audio
                key={file.id}
                src={file.blobUrl}
                controls
                className="mt-3 w-full"
                onError={() => setAudioError(true)}
              />
            ) : (
              <p className="mt-3 text-xs text-red-600 dark:text-red-400">
                Audio codec unsupported in this browser. Download to listen locally.
              </p>
            )}
          </div>
        )}

        {file.category === 'pdf' && file.blobUrl && (
          <iframe
            key={file.id}
            src={file.blobUrl}
            title={`PDF preview of ${file.name}`}
            sandbox="allow-scripts allow-downloads"
            referrerPolicy="no-referrer"
            className="h-[320px] w-full rounded-lg border border-[#E5DFD3] dark:border-[#2C2924] bg-white"
          />
        )}

        {file.category === 'text' && (
          <div className="w-full h-full max-h-[320px] flex flex-col rounded-lg border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#E5DFD3] dark:border-[#2C2924] px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-mono text-[#6B655D] dark:text-[#A39B8E]">
                <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                UTF-8 Text
              </span>
              <div className="flex items-center gap-2">
                {file.extension === 'json' && (
                  <button
                    type="button"
                    onClick={() => setPrettyJson((p) => !p)}
                    className="px-2 py-1 rounded border border-[#E5DFD3] dark:border-[#34302A] text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]"
                  >
                    {prettyJson ? 'Raw' : 'Format JSON'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyText}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E5DFD3] dark:border-[#34302A] text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]"
                >
                  {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-3 text-xs font-mono leading-relaxed text-[#181715] dark:text-[#E7E1D6] whitespace-pre-wrap break-words">
              {textContent}
            </pre>
          </div>
        )}

        {(file.category === 'other' || file.category === 'archive') && (
          <div className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] p-6 text-center max-w-xs">
            <FileText className="mx-auto h-7 w-7 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
              Binary or Archive File
            </p>
            <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
              Inline preview is not available for .{file.extension || 'unknown'} files.
            </p>
          </div>
        )}
      </div>

      {/* Instant Local Auto-Enhance Controls for Images */}
      {enhanceable && (
        <div className="border-t border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4]/80 dark:bg-[#181613] px-4 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B655D] dark:text-[#A39B8E]">
              {enhancingBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9E7B3E]" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" />
              )}
              Photo Enhance
            </span>

            <div className="flex items-center gap-1.5 shrink-0">
              {isEnhanced && originalPreviewUrl && (
                <button
                  type="button"
                  onClick={() => setCompareActive((c) => !c)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border whitespace-nowrap shrink-0 transition-colors ${
                    compareActive
                      ? 'border-[#9E7B3E] bg-[#9E7B3E] text-white'
                      : 'border-[#D8D0C2] dark:border-[#34302A] text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F]'
                  }`}
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  {compareActive ? 'Done' : 'Before / After'}
                </button>
              )}
              {isEnhanced && (
                <button
                  type="button"
                  onClick={() => onRevertImage(file)}
                  disabled={enhancingBusy}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8] whitespace-nowrap shrink-0 disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  Revert
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {ENHANCE_PRESETS.map((preset) => {
              const active = file.enhancedPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={enhancingBusy}
                  title={preset.description}
                  onClick={() => onEnhanceImage(file, preset.id)}
                  className={`rounded-lg border px-1.5 py-1 text-[11px] font-medium transition-colors truncate disabled:opacity-50 ${
                    active
                      ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#2A241A] text-[#7E602D] dark:text-[#D9B675]'
                      : 'border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-[#181715] dark:text-[#F4F0E8] hover:border-[#C8BEA9]'
                  }`}
                >
                  {preset.label.split(' ')[0]}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer Actions */}
      <div className="border-t border-[#E5DFD3] dark:border-[#2C2924] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {file.category === 'image' && (
            <>
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors whitespace-nowrap shrink-0"
              >
                {zoomed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                {zoomed ? 'Fit' : '100%'}
              </button>
              <button
                type="button"
                aria-label="Add image to slideshow"
                onClick={() => onAddToSlideshow(file)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                Slideshow
              </button>
            </>
          )}
          {file.category === 'audio' && (
            <button
              type="button"
              onClick={() => onUseAsAudio(file)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
            >
              <Music className="h-3.5 w-3.5" />
              Use as Music
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => onDownload(file)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181715] dark:bg-[#F4F0E8] text-[#FAF8F4] dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          Download
        </button>
      </div>
    </aside>
  );
}
