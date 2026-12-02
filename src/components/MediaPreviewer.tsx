import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  Film,
  ImagePlus,
  Maximize2,
  Minimize2,
  Music,
  X,
} from 'lucide-react';
import type { WorkspaceFile } from '../types/workspace';
import { formatBytes } from '../utils/archiveSecurity';

interface MediaPreviewerProps {
  file: WorkspaceFile | null;
  onClose: () => void;
  onDownload: (file: WorkspaceFile) => void;
  onAddToSlideshow: (file: WorkspaceFile) => void;
  onUseAsAudio: (file: WorkspaceFile) => void;
}

export function MediaPreviewer({
  file,
  onClose,
  onDownload,
  onAddToSlideshow,
  onUseAsAudio,
}: MediaPreviewerProps) {
  const [zoomed, setZoomed] = useState(false);
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [videoError, setVideoError] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [prettyJson, setPrettyJson] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setZoomed(false);
    setImageDims(null);
    setVideoError(false);
    setAudioError(false);
    setCopied(false);
  }, [file?.id]);

  const textContent = useMemo(() => {
    if (!file || file.category !== 'text') return '';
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
      <div className="flex h-full min-h-[320px] flex-col items-center justify-center rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1B1916] p-8 text-center">
        <p className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
          Select a file to inspect
        </p>
        <p className="mt-2 max-w-xs text-xs leading-relaxed text-[#6B655D] dark:text-[#A39B8E]">
          Click any extracted image, video, audio track, PDF, or text file to preview it directly
          in the browser.
        </p>
      </div>
    );
  }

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
      className="flex flex-col rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[#E5DFD3] dark:border-[#2C2924] px-4 py-3.5">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-[#181715] dark:text-[#F4F0E8]">
            {file.name}
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#6B655D] dark:text-[#A39B8E] font-mono tabular-nums">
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
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="rounded-lg p-1.5 text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Preview Stage */}
      <div className="flex-1 bg-[#F5F1E9] dark:bg-[#141311] p-4 min-h-[260px] max-h-[500px] overflow-auto flex items-center justify-center">
        {file.category === 'image' && file.blobUrl && (
          <div className="relative w-full h-full flex items-center justify-center">
            <img
              src={file.blobUrl}
              alt={file.name}
              onLoad={(e) => {
                const target = e.currentTarget;
                setImageDims({ w: target.naturalWidth, h: target.naturalHeight });
              }}
              className={`rounded-lg shadow-xs transition-transform ${
                zoomed ? 'max-w-none cursor-zoom-out' : 'max-h-[380px] max-w-full object-contain cursor-zoom-in'
              }`}
              onClick={() => setZoomed((z) => !z)}
            />
          </div>
        )}

        {file.category === 'video' && file.blobUrl && (
          <div className="w-full">
            {!videoError ? (
              <video
                key={file.id}
                src={file.blobUrl}
                controls
                className="w-full max-h-[380px] rounded-lg bg-black"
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
          <div className="w-full max-w-md rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#F3EFE6] dark:bg-[#2A2620] text-[#8C6B32] dark:text-[#C29B57]">
              <Music className="h-6 w-6" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-medium text-[#181715] dark:text-[#F4F0E8] truncate">
              {file.name}
            </p>
            {!audioError ? (
              <audio
                key={file.id}
                src={file.blobUrl}
                controls
                className="mt-4 w-full"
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
            className="h-[380px] w-full rounded-lg border border-[#E5DFD3] dark:border-[#2C2924] bg-white"
          />
        )}

        {file.category === 'text' && (
          <div className="w-full h-full max-h-[380px] flex flex-col rounded-lg border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] overflow-hidden">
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
            <pre className="flex-1 overflow-auto p-3.5 text-xs font-mono leading-relaxed text-[#181715] dark:text-[#E7E1D6] whitespace-pre-wrap break-words">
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

      {/* Footer Actions */}
      <div className="border-t border-[#E5DFD3] dark:border-[#2C2924] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {file.category === 'image' && (
            <>
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors"
              >
                {zoomed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                {zoomed ? 'Fit' : '100%'}
              </button>
              <button
                type="button"
                onClick={() => onAddToSlideshow(file)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                Add to Slideshow
              </button>
            </>
          )}
          {file.category === 'audio' && (
            <button
              type="button"
              onClick={() => onUseAsAudio(file)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity"
            >
              <Music className="h-3.5 w-3.5" />
              Use as Slideshow Music
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => onDownload(file)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#181715] dark:bg-[#F4F0E8] text-[#FAF8F4] dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity"
        >
          <Download className="h-3.5 w-3.5" />
          Download
        </button>
      </div>
    </aside>
  );
}
