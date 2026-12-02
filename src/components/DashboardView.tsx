import { DragEvent, useState } from 'react';
import {
  Archive,
  Clock,
  Cloud,
  Film,
  FolderOpen,
  HardDrive,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  RecentArchiveRecord,
  SavedSlideshowRecord,
  SlideshowTemplateId,
  WorkspaceFile,
} from '../types/workspace';
import { formatBytes } from '../utils/archiveSecurity';
import { formatDurationClock } from '../utils/magicArrange';
import { SLIDESHOW_TEMPLATES } from '../utils/templates';

interface DashboardViewProps {
  files: WorkspaceFile[];
  recentArchives: RecentArchiveRecord[];
  savedSlideshows: SavedSlideshowRecord[];
  storageStats: { usedBytes: number; quotaBytes: number; percent: number };
  linkedVaultUsername: string | null;
  onUploadZipFiles: (files: File[]) => void;
  onUploadTrigger: () => void;
  onLoadSample: () => void;
  onOpenWorkspace: () => void;
  onOpenStudio: (templateId?: SlideshowTemplateId) => void;
  onOpenCloudVault: (tab?: 'save' | 'unlock') => void;
  onLoadSavedSlideshow: (record: SavedSlideshowRecord) => void;
  onDeleteSavedSlideshow: (record: SavedSlideshowRecord) => void;
  onClearWorkspaceRequest: () => void;
}

export function DashboardView({
  files,
  recentArchives,
  savedSlideshows,
  storageStats,
  linkedVaultUsername,
  onUploadZipFiles,
  onUploadTrigger,
  onLoadSample,
  onOpenWorkspace,
  onOpenStudio,
  onOpenCloudVault,
  onLoadSavedSlideshow,
  onDeleteSavedSlideshow,
  onClearWorkspaceRequest,
}: DashboardViewProps) {
  const [dragActive, setDragActive] = useState(false);

  const imageFilesCount = files.filter((f) => f.category === 'image').length;
  const totalWorkspaceBytes = files.reduce((acc, f) => acc + f.size, 0);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadZipFiles(Array.from(e.dataTransfer.files));
    }
  };

  return (
    <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header + Quick Actions */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
        <div>
          <p className="text-xs font-medium tracking-[0.16em] uppercase text-[#8C6B32] dark:text-[#C29B57]">
            Creative Overview
          </p>
          <h1 className="mt-1.5 font-serif text-3xl sm:text-4xl font-medium text-[#181715] dark:text-[#F4F0E8]">
            Workspace Dashboard
          </h1>
          <p className="mt-2 text-sm text-[#6B655D] dark:text-[#A39B8E]">
            Manage extracted ZIP archives, revisit recent slideshows, and monitor browser storage.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onUploadTrigger}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-sm font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            Upload ZIPs
          </button>
          <button
            type="button"
            onClick={onOpenWorkspace}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-[#181715] dark:text-[#F4F0E8] text-sm font-medium hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors whitespace-nowrap shrink-0"
          >
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
            Open Workspace
          </button>
          <button
            type="button"
            onClick={() => onOpenStudio()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-[#181715] dark:text-[#F4F0E8] text-sm font-medium hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors whitespace-nowrap shrink-0"
          >
            <Film className="h-4 w-4" aria-hidden="true" />
            Create Slideshow
          </button>
          <button
            type="button"
            onClick={() => onOpenCloudVault(files.length > 0 ? 'save' : 'unlock')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#9E7B3E]/50 dark:border-[#C29B57]/50 bg-[#F3EFE6] dark:bg-[#25211A] text-[#7E602D] dark:text-[#E2C282] text-sm font-medium hover:bg-[#EAE3D5] dark:hover:bg-[#2E2820] transition-colors whitespace-nowrap shrink-0"
          >
            <Cloud className="h-4 w-4" aria-hidden="true" />
            {linkedVaultUsername ? `Vault (@${linkedVaultUsername})` : 'Cloud Vault'}
          </button>
        </div>
      </div>

      {/* Drag & Drop Upload + Local Storage Usage */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`lg:col-span-8 rounded-2xl border-2 border-dashed p-6 sm:p-8 transition-colors flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 ${
            dragActive
              ? 'border-[#9E7B3E] bg-[#F3EFE6] dark:bg-[#26221B]'
              : 'border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#1B1916]'
          }`}
        >
          <div>
            <h2 className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Drop one or more ZIP archives to unpack
            </h2>
            <p className="mt-1.5 text-sm text-[#6B655D] dark:text-[#A39B8E] max-w-lg">
              Select multiple .zip files in one take — each archive merges cleanly into its own
              folder inside your local browser workspace.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onUploadTrigger}
                className="px-4 py-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity"
              >
                Choose ZIP Files
              </button>
              <button
                type="button"
                onClick={onLoadSample}
                className="px-4 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors"
              >
                Load Sample Creative Archive
              </button>
            </div>
          </div>
          <div className="hidden sm:flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-[#F3EFE6] dark:bg-[#25221D] text-[#8C6B32] dark:text-[#C29B57]">
            <Archive className="h-7 w-7" aria-hidden="true" />
          </div>
        </div>

        {/* Storage Usage Card */}
        <div className="lg:col-span-4 rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-[#181715] dark:text-[#F4F0E8] flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                Local Storage
              </span>
              <span className="text-xs font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                {storageStats.percent.toFixed(1)}% used
              </span>
            </div>

            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
              <div
                className="h-full rounded-full bg-[#9E7B3E] dark:bg-[#C29B57] transition-all duration-300"
                style={{ width: `${Math.max(2, Math.min(100, storageStats.percent))}%` }}
              />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <p className="text-[#6B655D] dark:text-[#A39B8E]">Active Files</p>
                <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#181715] dark:text-[#F4F0E8]">
                  {files.length} ({imageFilesCount} photos)
                </p>
              </div>
              <div>
                <p className="text-[#6B655D] dark:text-[#A39B8E]">Workspace Size</p>
                <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#181715] dark:text-[#F4F0E8]">
                  {formatBytes(totalWorkspaceBytes)}
                </p>
              </div>
            </div>
          </div>

          {files.length > 0 && (
            <button
              type="button"
              onClick={onClearWorkspaceRequest}
              className="mt-5 inline-flex items-center justify-center gap-1.5 w-full rounded-lg border border-red-200 dark:border-red-900/50 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Clear Workspace Cache
            </button>
          )}
        </div>
      </div>

      {/* Recent Archives & Recent Slideshows */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recently Opened ZIP Archives */}
        <section className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Recent ZIP Archives
            </h2>
            <button
              type="button"
              onClick={onOpenWorkspace}
              className="text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
            >
              View Explorer
            </button>
          </div>

          {recentArchives.length === 0 ? (
            <div className="mt-6 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4] dark:bg-[#161412] p-6 text-center">
              <p className="text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
                No archives opened yet
              </p>
              <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
                Upload any .zip file or load the sample archive to begin.
              </p>
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-[#E5DFD3] dark:divide-[#2C2924]">
              {recentArchives.map((item) => (
                <li
                  key={item.id}
                  className="py-3.5 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
                      {item.archiveName}
                    </p>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-[#6B655D] dark:text-[#A39B8E] font-mono tabular-nums">
                      <span>{item.fileCount} files</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(item.totalSize)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{new Date(item.openedAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenWorkspace}
                    className="px-3 py-1.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors whitespace-nowrap shrink-0"
                  >
                    Inspect
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Recent Slideshows */}
        <section className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Recent Slideshows
            </h2>
            <button
              type="button"
              onClick={() => onOpenStudio()}
              className="text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
            >
              Open Studio
            </button>
          </div>

          {savedSlideshows.length === 0 ? (
            <div className="mt-6 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4] dark:bg-[#161412] p-6 text-center">
              <p className="text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
                No saved slideshows yet
              </p>
              <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
                Select photos in the Workspace and save your first slideshow project in Studio.
              </p>
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-[#E5DFD3] dark:divide-[#2C2924]">
              {savedSlideshows.map((show) => (
                <li
                  key={show.id}
                  className="py-3.5 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
                      {show.title}
                    </p>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-[#6B655D] dark:text-[#A39B8E] font-mono tabular-nums">
                      <span>{show.slideCount} slides</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDurationClock(show.totalDuration)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{show.aspectRatio}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onLoadSavedSlideshow(show)}
                      className="px-3 py-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSavedSlideshow(show)}
                      aria-label={`Delete slideshow ${show.title}`}
                      className="p-1.5 rounded-lg text-[#6B655D] dark:text-[#A39B8E] hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Creative Templates Launcher */}
      <section>
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Creative Slideshow Templates
            </h2>
            <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
              Launch Slideshow Studio preconfigured with pacing, transitions, and framing.
            </p>
          </div>
          <Clock className="h-4 w-4 text-[#8C6B32] dark:text-[#C29B57] hidden sm:block" aria-hidden="true" />
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {SLIDESHOW_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => onOpenStudio(tpl.id)}
              className="text-left rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-5 hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors group"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8] group-hover:text-[#8C6B32] dark:group-hover:text-[#C29B57] transition-colors">
                  {tpl.name}
                </span>
                <span className="text-xs font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
                  {tpl.aspectRatio}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[#6B655D] dark:text-[#A39B8E]">
                {tpl.description}
              </p>
              <div className="mt-3 flex items-center gap-2 text-[11px] font-mono text-[#6B655D] dark:text-[#A39B8E]">
                <Sparkles className="h-3 w-3 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                <span>{tpl.defaultDuration}s/slide</span>
                <span aria-hidden="true">·</span>
                <span>{tpl.transitions.join(' / ')}</span>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
