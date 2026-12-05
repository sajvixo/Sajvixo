import { DragEvent, KeyboardEvent, memo, MouseEvent, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowDownUp,
  CheckSquare,
  ChevronRight,
  Cloud,
  Download,
  Edit3,
  Expand,
  File as FileIcon,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Grid,
  ImagePlus,
  Layers,
  List,
  Loader2,
  MoreVertical,
  Music,
  PackageCheck,
  Radio,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ArchiveSecurityReport,
  EnhancePreset,
  ExtractionProgress,
  FolderNode,
  MediaCategory,
  WorkspaceFile,
  WorkspacePreferences,
} from '../types/workspace';
import {
  buildFolderTree,
  filterAndSortFiles,
  formatBytes,
} from '../utils/archiveSecurity';
import { canEnhanceWorkspaceImage } from '../utils/imageEnhance';
import type { OfflineIndexProgress } from '../utils/storage';
import { LightboxModal } from './LightboxModal';
import { LightTableView } from './LightTableView';
import { MediaPreviewer } from './MediaPreviewer';

interface WorkspaceViewProps {
  files: WorkspaceFile[];
  explicitFolders: string[];
  prefs: WorkspacePreferences;
  progress: ExtractionProgress | null;
  packingProgress: number | null;
  enhancingBusy: boolean;
  securityReport: ArchiveSecurityReport | null;
  errorMessage: string | null;
  statusMessage: string | null;
  onDismissError: () => void;
  onDismissStatus: () => void;
  onCancelExtraction?: () => void;
  onUpdatePrefs: (patch: Partial<WorkspacePreferences>) => void;
  onUploadZipFiles: (files: File[]) => void;
  onUploadTrigger: () => void;
  onLoadSample: () => void;
  onCreateFolder: (folderPath: string) => void;
  onRenameFile: (fileId: string, newName: string) => void;
  onMoveFile: (fileId: string, targetFolder: string) => void;
  onDownloadSingle: (file: WorkspaceFile) => void;
  onDownloadSelectedZip: (files: WorkspaceFile[]) => void;
  onRebuildFullZip: () => void;
  onRequestDeleteFiles: (files: WorkspaceFile[]) => void;
  onClearWorkspaceRequest: () => void;
  onEnhanceImages: (files: WorkspaceFile[], preset: EnhancePreset) => void;
  onRevertImages: (files: WorkspaceFile[]) => void;
  onSendImagesToSlideshow: (files: WorkspaceFile[]) => void;
  onUseAudioInSlideshow: (file: WorkspaceFile) => void;
  linkedVaultUsername: string | null;
  offlineIndexProgress?: OfflineIndexProgress | null;
  onHydrateFile?: (
    fileId: string,
    options?: { includeOriginal?: boolean; pinGroup?: string }
  ) => Promise<WorkspaceFile | null>;
  onSetHydrationPins?: (group: string, ids: string[]) => void;
  onOpenCloudVault: (tab?: 'save' | 'unlock') => void;
  onOpenBeam?: () => void;
}

const CATEGORY_TABS: Array<{ id: MediaCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'pdf', label: 'PDF' },
  { id: 'text', label: 'Text' },
];

const RENDER_PAGE_SIZE = 60;

export const WorkspaceView = memo(function WorkspaceView({
  files,
  explicitFolders,
  prefs,
  progress,
  packingProgress,
  enhancingBusy,
  securityReport,
  errorMessage,
  statusMessage,
  onDismissError,
  onDismissStatus,
  onCancelExtraction,
  onUpdatePrefs,
  onUploadZipFiles,
  onUploadTrigger,
  onLoadSample,
  onCreateFolder,
  onRenameFile,
  onMoveFile,
  onDownloadSingle,
  onDownloadSelectedZip,
  onRebuildFullZip,
  onRequestDeleteFiles,
  onClearWorkspaceRequest,
  onEnhanceImages,
  onRevertImages,
  onSendImagesToSlideshow,
  onUseAudioInSlideshow,
  linkedVaultUsername,
  offlineIndexProgress = null,
  onHydrateFile,
  onSetHydrationPins,
  onOpenCloudVault,
  onOpenBeam,
}: WorkspaceViewProps) {
  const [currentFolder, setCurrentFolder] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set(['']));
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MediaCategory | 'all'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxDepthMode, setLightboxDepthMode] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [renderLimit, setRenderLimit] = useState(RENDER_PAGE_SIZE);

  // Inline modals/popovers
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFile, setRenamingFile] = useState<WorkspaceFile | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [movingFile, setMovingFile] = useState<WorkspaceFile | null>(null);
  const [moveTargetFolder, setMoveTargetFolder] = useState('');
  const [contextMenu, setContextMenu] = useState<{
    file: WorkspaceFile;
    x: number;
    y: number;
  } | null>(null);

  const folderTree = useMemo(
    () => buildFolderTree(files, explicitFolders),
    [files, explicitFolders]
  );

  // Collect flat list of all folder paths for "Move to folder"
  const allFolderPaths = useMemo(() => {
    const paths = [''];
    const walk = (node: FolderNode) => {
      if (node.path) paths.push(node.path);
      node.children.forEach(walk);
    };
    walk(folderTree);
    return paths;
  }, [folderTree]);

  const visibleFiles = useMemo(
    () =>
      filterAndSortFiles(files, {
        currentFolder,
        includeSubfolders: prefs.includeSubfolders || searchQuery.trim().length > 0,
        searchQuery,
        categoryFilter,
        sortBy: prefs.sortBy,
        sortDir: prefs.sortDir,
      }),
    [files, currentFolder, prefs.includeSubfolders, prefs.sortBy, prefs.sortDir, searchQuery, categoryFilter]
  );

  // Reset incremental render window when folder, query, filter, or sort changes
  useEffect(() => {
    setRenderLimit(RENDER_PAGE_SIZE);
  }, [currentFolder, searchQuery, categoryFilter, prefs.sortBy, prefs.sortDir, prefs.includeSubfolders]);

  const renderedFiles = useMemo(
    () => (visibleFiles.length > renderLimit ? visibleFiles.slice(0, renderLimit) : visibleFiles),
    [visibleFiles, renderLimit]
  );
  const remainingCount = Math.max(0, visibleFiles.length - renderedFiles.length);

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? null,
    [files, activeFileId]
  );

  const selectedFiles = useMemo(
    () => files.filter((f) => selectedIds.has(f.id)),
    [files, selectedIds]
  );

  const selectedImages = useMemo(
    () => selectedFiles.filter((f) => f.category === 'image'),
    [selectedFiles]
  );

  const selectedEnhanceable = useMemo(
    () => selectedImages.filter((f) => canEnhanceWorkspaceImage(f)),
    [selectedImages]
  );

  const selectedRevertable = useMemo(
    () => selectedImages.filter((f) => Boolean(f.hasOriginal || f.originalData)),
    [selectedImages]
  );

  // Auto-select the first visible file so sticky preview is populated on desktop
  useEffect(() => {
    if (visibleFiles.length === 0) return;
    if (!activeFileId || !files.some((f) => f.id === activeFileId)) {
      const preferred =
        visibleFiles.find((f) => f.category === 'image') ?? visibleFiles[0];
      setActiveFileId(preferred.id);
    }
  }, [files, visibleFiles, activeFileId]);

  // Hydrate ONLY the active preview/lightbox file on demand (and skip eager preview load on small phones until Lightbox opens)
  useEffect(() => {
    if (!onHydrateFile) return;
    if (!activeFileId) {
      onSetHydrationPins?.('preview', []);
      return;
    }
    const isDesktopSidePreview =
      typeof window !== 'undefined' &&
      window.innerWidth >= 768 &&
      prefs.viewMode !== 'light-table';
    if (!lightboxOpen && !isDesktopSidePreview) {
      onSetHydrationPins?.('preview', []);
      return;
    }
    const target = files.find((f) => f.id === activeFileId);
    if (!target) return;
    if (target.dataLoaded === false || !target.blobUrl) {
      void onHydrateFile(activeFileId, { pinGroup: 'preview' });
    } else {
      onSetHydrationPins?.('preview', [activeFileId]);
    }
  }, [activeFileId, lightboxOpen, prefs.viewMode, files, onHydrateFile, onSetHydrationPins]);

  useEffect(() => {
    return () => {
      onSetHydrationPins?.('preview', []);
    };
  }, [onSetHydrationPins]);

  // Auto-expand root folders when new files arrive
  useEffect(() => {
    if (folderTree.children.length > 0) {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        next.add('');
        folderTree.children.forEach((c) => next.add(c.path));
        return next;
      });
    }
  }, [folderTree]);

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const toggleExpandFolder = (path: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleSelectFile = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelectedIds(new Set(visibleFiles.map((f) => f.id)));
  };

  const deselectAll = () => {
    setSelectedIds(new Set());
  };

  const openContextMenu = (e: MouseEvent, file: WorkspaceFile) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 200;
    const menuHeight = 250;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 16);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 16);
    setContextMenu({ file, x: Math.max(8, x), y: Math.max(8, y) });
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadZipFiles(Array.from(e.dataTransfer.files));
    }
  };

  const handleGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (visibleFiles.length === 0) return;
    const currentIndex = activeFileId
      ? visibleFiles.findIndex((f) => f.id === activeFileId)
      : -1;

    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      const nextIdx = Math.min(visibleFiles.length - 1, currentIndex + 1);
      setActiveFileId(visibleFiles[nextIdx].id);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const prevIdx = Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1);
      setActiveFileId(visibleFiles[prevIdx].id);
    } else if (e.key === 'Delete' && activeFile) {
      e.preventDefault();
      onRequestDeleteFiles([activeFile]);
    }
  };

  const breadcrumbs = useMemo(() => {
    if (!currentFolder) return [];
    const parts = currentFolder.split('/').filter(Boolean);
    return parts.map((part, idx) => ({
      label: part,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentFolder]);

  const renderFolderNode = (node: FolderNode, depth = 0) => {
    const isSelected = currentFolder === node.path;
    const isExpanded = expandedFolders.has(node.path);
    const hasChildren = node.children.length > 0;

    return (
      <div key={node.path || 'root'}>
        <div
          className={`flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors ${
            isSelected
              ? 'bg-[#EAE3D5] dark:bg-[#2B2720] text-[#181715] dark:text-[#F4F0E8] font-medium'
              : 'text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#23201B] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
          }`}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggleExpandFolder(node.path)}
                aria-label={isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
                className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10"
              >
                <ChevronRight
                  className={`h-3.5 w-3.5 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                />
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <button
              type="button"
              onClick={() => setCurrentFolder(node.path)}
              className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
            >
              {isSelected ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#9E7B3E] dark:text-[#C29B57]" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
          </div>

          <span className="ml-2 font-mono text-[11px] tabular-nums opacity-75">
            {node.fileCount}
          </span>
        </div>

        {hasChildren && isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {node.children.map((child) => renderFolderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderFileIcon = (file: WorkspaceFile) => {
    switch (file.category) {
      case 'video':
        return <Film className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" />;
      case 'audio':
        return <Music className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" />;
      case 'pdf':
      case 'text':
        return <FileText className="h-5 w-5 text-[#6B655D] dark:text-[#A39B8E]" />;
      case 'archive':
        return <Archive className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" />;
      default:
        return <FileIcon className="h-5 w-5 text-[#6B655D] dark:text-[#A39B8E]" />;
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={handleDrop}
      className="relative mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-8 pt-6 pb-24 md:pb-6 space-y-5"
    >
      {/* Drag-Drop Overlay */}
      {dragActive && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#181715]/60 backdrop-blur-xs pointer-events-none">
          <div className="rounded-2xl border-2 border-dashed border-[#C29B57] bg-[#FAF8F4] dark:bg-[#1E1C19] px-10 py-8 text-center shadow-xl">
            <Upload className="mx-auto h-8 w-8 text-[#9E7B3E]" />
            <p className="mt-3 font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Drop one or more ZIP archives
            </p>
            <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
              Each archive extracts into its own dedicated folder
            </p>
          </div>
        </div>
      )}

      {/* Workspace Header & Primary Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl font-medium text-[#181715] dark:text-[#F4F0E8]">
            ZIP Workspace
          </h1>
          <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
            Upload multiple archives into merged folders, preview side by side, and auto-enhance photos locally.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onUpdatePrefs({ autoEnhanceOnUpload: !prefs.autoEnhanceOnUpload })
            }
            aria-pressed={prefs.autoEnhanceOnUpload}
            title="Automatically enhance extracted photos right after unpacking"
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              prefs.autoEnhanceOnUpload
                ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#2A241A] text-[#7E602D] dark:text-[#E2C282]'
                : 'border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-[#6B655D] dark:text-[#A39B8E]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Auto-Enhance: {prefs.autoEnhanceOnUpload ? 'On' : 'Off'}
          </button>

          <button
            type="button"
            onClick={onUploadTrigger}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Upload ZIPs
          </button>

          <button
            type="button"
            onClick={onLoadSample}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors whitespace-nowrap shrink-0"
          >
            Sample ZIP
          </button>

          <button
            type="button"
            onClick={() => onOpenCloudVault(files.length > 0 ? 'save' : 'unlock')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#9E7B3E]/50 dark:border-[#C29B57]/50 bg-[#F3EFE6] dark:bg-[#24201A] text-xs font-medium text-[#7E602D] dark:text-[#E2C282] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2921] transition-colors whitespace-nowrap shrink-0"
          >
            <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
            {linkedVaultUsername ? `Cloud: @${linkedVaultUsername}` : 'Cloud Vault'}
          </button>

          {onOpenBeam && (
            <button
              type="button"
              onClick={onOpenBeam}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors whitespace-nowrap shrink-0"
            >
              <Radio className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
              Beam (QR)
            </button>
          )}

          {files.length > 0 && (
            <>
              <button
                type="button"
                onClick={onRebuildFullZip}
                disabled={packingProgress !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#9E7B3E]/50 dark:border-[#C29B57]/50 bg-[#F3EFE6] dark:bg-[#24201A] text-xs font-medium text-[#7E602D] dark:text-[#D5B272] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2921] transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {packingProgress !== null ? `Packing ${packingProgress}%` : 'Download ZIP'}
              </button>

              <button
                type="button"
                onClick={onClearWorkspaceRequest}
                aria-label="Clear workspace cache"
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-red-200 dark:border-red-900/50 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </button>
            </>
          )}
        </div>
      </div>

      {/* Extraction, Thumbnail Generation & Auto-Enhance Batch Progress */}
      {progress && progress.phase !== 'complete' && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[#181715] dark:text-[#F4F0E8] truncate min-w-0">
              {progress.totalArchives && progress.totalArchives > 1
                ? `Archive ${progress.archiveIndex}/${progress.totalArchives} (${progress.archiveName}) · `
                : ''}
              {progress.phase === 'reading'
                ? 'Reading archive: '
                : progress.phase === 'validating'
                ? 'Validating archive: '
                : progress.phase === 'thumbnails'
                ? 'Generating thumbnails: '
                : progress.phase === 'enhancing'
                ? 'Auto-enhancing photo: '
                : progress.phase === 'saving'
                ? 'Saving offline: '
                : 'Extracting: '}
              {progress.currentFile}
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
                {progress.percent}%
                {progress.totalFiles > 0
                  ? ` (${progress.processedFiles}/${progress.totalFiles})`
                  : ''}
              </span>
              {onCancelExtraction && (
                <button
                  type="button"
                  onClick={onCancelExtraction}
                  className="rounded-md border border-[#D8D0C2] dark:border-[#3A352E] px-2 py-0.5 text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:text-red-700 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800/60"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
            <div
              className="h-full bg-[#9E7B3E] dark:bg-[#C29B57] transition-all duration-150"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Error / Security Warning / Success Banners */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-300"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="text-xs font-medium underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-[#F3EFE6] dark:bg-[#23201A] px-4 py-2.5 text-xs text-[#181715] dark:text-[#F4F0E8]"
        >
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={onDismissStatus}
            className="font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {securityReport && securityReport.warnings.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
          <p className="font-semibold">Archive Security Notices</p>
          {securityReport.warnings.map((w, idx) => (
            <p key={idx}>• {w.message}</p>
          ))}
        </div>
      )}

      {/* One-time low-RAM offline index migration banner */}
      {offlineIndexProgress && (
        <div
          data-testid="offline-index-progress"
          className="rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#1B1916] px-4 py-3 text-xs"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 font-medium text-[#181715] dark:text-[#F4F0E8]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9E7B3E] dark:text-[#C29B57]" />
              Indexing saved offline library for fast startup (one-time)…
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
                {offlineIndexProgress.indexed}/{offlineIndexProgress.total}
              </span>
              <button
                type="button"
                onClick={onClearWorkspaceRequest}
                className="rounded-md border border-[#D8D0C2] dark:border-[#3A352E] px-2 py-0.5 text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:text-red-700 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800/60"
              >
                Clear Cache
              </button>
            </div>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
            <div
              className="h-full bg-[#9E7B3E] dark:bg-[#C29B57] transition-all duration-150"
              style={{
                width: `${
                  offlineIndexProgress.total > 0
                    ? Math.max(
                        4,
                        Math.round(
                          (offlineIndexProgress.indexed / offlineIndexProgress.total) * 100
                        )
                      )
                    : 10
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Empty State */}
      {files.length === 0 && !progress && !offlineIndexProgress && (
        <div className="rounded-2xl border-2 border-dashed border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#1B1916] px-6 py-16 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F3EFE6] dark:bg-[#26221C] text-[#8C6B32] dark:text-[#C29B57]">
            <Archive className="h-7 w-7" aria-hidden="true" />
          </div>
          <h2 className="mt-4 font-serif text-3xl font-medium text-[#181715] dark:text-[#F4F0E8]">
            Drop one or more ZIP archives to begin
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-[#6B655D] dark:text-[#A39B8E]">
            Upload multiple archives in one take — each ZIP unpacks into its own folder inside
            your browser and auto-enhances extracted photos when enabled.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onUploadTrigger}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-sm font-medium hover:opacity-90 transition-opacity"
            >
              <Upload className="h-4 w-4" />
              Select ZIP Files
            </button>
            <button
              type="button"
              onClick={onLoadSample}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] text-sm font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#2C2822] transition-colors"
            >
              Load Sample Creative Archive
            </button>
            <button
              type="button"
              onClick={() => onOpenCloudVault('unlock')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#9E7B3E]/50 dark:border-[#C29B57]/50 bg-[#F3EFE6] dark:bg-[#24201A] text-sm font-medium text-[#7E602D] dark:text-[#E2C282] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2921] transition-colors"
            >
              <Cloud className="h-4 w-4" aria-hidden="true" />
              Unlock Cloud Vault
            </button>
          </div>
        </div>
      )}

      {/* Active Workspace Split: Side-by-side at md+ with sticky preview inspector */}
      {files.length > 0 && (
        <div
          data-testid="workspace-split-grid"
          className="grid grid-cols-1 md:grid-cols-12 gap-4 lg:gap-5 items-start"
        >
          {/* Left: Folder Tree */}
          <div className="md:col-span-3 md:sticky md:top-[76px] rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-3.5">
            <div className="flex items-center justify-between px-1 pb-2.5 border-b border-[#E5DFD3] dark:border-[#2C2924]">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#6B655D] dark:text-[#A39B8E]">
                Folders
              </span>
              <button
                type="button"
                onClick={() => {
                  setNewFolderName('');
                  setNewFolderOpen(true);
                }}
                aria-label="Create new folder"
                title="Create new folder"
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F]"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                New
              </button>
            </div>

            {newFolderOpen && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newFolderName.trim()) return;
                  const targetPath = currentFolder
                    ? `${currentFolder}/${newFolderName.trim()}`
                    : newFolderName.trim();
                  onCreateFolder(targetPath);
                  setNewFolderOpen(false);
                }}
                className="mt-2.5 flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Folder name"
                  autoFocus
                  className="min-w-0 flex-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#141311] px-2.5 py-1.5 text-xs text-[#181715] dark:text-[#F4F0E8]"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium"
                >
                  Add
                </button>
              </form>
            )}

            <div className="mt-2.5 max-h-[240px] md:max-h-[calc(100vh-220px)] overflow-y-auto space-y-0.5">
              {renderFolderNode(folderTree)}
            </div>
          </div>

          {/* Center: Explorer + Filter Bar (expands full width in Light Table mode) */}
          <div className={`${prefs.viewMode === 'light-table' ? 'md:col-span-9' : 'md:col-span-5'} space-y-3.5`}>
            {/* Search, Sort, View Controls */}
            <div className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-3.5 space-y-3">
              {/* Breadcrumbs */}
              <nav aria-label="Folder breadcrumbs" className="flex flex-wrap items-center gap-1 text-xs">
                <button
                  type="button"
                  onClick={() => setCurrentFolder('')}
                  className={`rounded px-1.5 py-0.5 hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] ${
                    currentFolder === ''
                      ? 'font-semibold text-[#181715] dark:text-[#F4F0E8]'
                      : 'text-[#6B655D] dark:text-[#A39B8E]'
                  }`}
                >
                  All Files
                </button>
                {breadcrumbs.map((crumb) => (
                  <div key={crumb.path} className="flex items-center gap-1">
                    <ChevronRight className="h-3 w-3 text-[#B8AE9E]" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => setCurrentFolder(crumb.path)}
                      className={`rounded px-1.5 py-0.5 hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] ${
                        currentFolder === crumb.path
                          ? 'font-semibold text-[#181715] dark:text-[#F4F0E8]'
                          : 'text-[#6B655D] dark:text-[#A39B8E]'
                      }`}
                    >
                      {crumb.label}
                    </button>
                  </div>
                ))}
              </nav>

              {/* Search & Sort Row */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#6B655D] dark:text-[#A39B8E]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search across folders..."
                    aria-label="Search files across folders"
                    className="w-full rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#141311] pl-8 pr-3 py-1.5 text-xs text-[#181715] dark:text-[#F4F0E8]"
                  />
                </div>

                <label className="sr-only" htmlFor="workspace-sort">
                  Sort files
                </label>
                <select
                  id="workspace-sort"
                  value={prefs.sortBy}
                  onChange={(e) =>
                    onUpdatePrefs({
                      sortBy: e.target.value as WorkspacePreferences['sortBy'],
                    })
                  }
                  className="rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#141311] px-2.5 py-1.5 text-xs text-[#181715] dark:text-[#F4F0E8]"
                >
                  <option value="name">Sort: Name</option>
                  <option value="size">Sort: Size</option>
                  <option value="type">Sort: Type</option>
                  <option value="date">Sort: Date</option>
                </select>

                <button
                  type="button"
                  onClick={() =>
                    onUpdatePrefs({ sortDir: prefs.sortDir === 'asc' ? 'desc' : 'asc' })
                  }
                  aria-label={`Sort direction: ${prefs.sortDir === 'asc' ? 'Ascending' : 'Descending'}`}
                  title="Toggle sort direction"
                  className="rounded-lg border border-[#E5DFD3] dark:border-[#34302A] p-1.5 text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                >
                  <ArrowDownUp className="h-3.5 w-3.5" />
                </button>

                <div className="flex items-center rounded-lg border border-[#E5DFD3] dark:border-[#34302A] p-0.5 bg-[#FAF8F4] dark:bg-[#141311]">
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs({ viewMode: 'grid' })}
                    aria-label="Grid view"
                    className={`rounded p-1 ${
                      prefs.viewMode === 'grid'
                        ? 'bg-white dark:bg-[#2A2620] text-[#181715] dark:text-[#F4F0E8] shadow-xs'
                        : 'text-[#6B655D] dark:text-[#A39B8E]'
                    }`}
                  >
                    <Grid className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs({ viewMode: 'list' })}
                    aria-label="List view"
                    title="List view"
                    className={`rounded p-1 ${
                      prefs.viewMode === 'list'
                        ? 'bg-white dark:bg-[#2A2620] text-[#181715] dark:text-[#F4F0E8] shadow-xs'
                        : 'text-[#6B655D] dark:text-[#A39B8E]'
                    }`}
                  >
                    <List className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs({ viewMode: 'light-table' })}
                    aria-label="Light Table view"
                    title="Photographer's Light Table & Camera Flythrough"
                    className={`rounded p-1 ${
                      prefs.viewMode === 'light-table'
                        ? 'bg-white dark:bg-[#2A2620] text-[#8C6B32] dark:text-[#C29B57] shadow-xs'
                        : 'text-[#6B655D] dark:text-[#A39B8E]'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Category Filter Tabs + Selection Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-1">
                  {CATEGORY_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        categoryFilter === tab.id
                          ? 'bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311]'
                          : 'text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={selectAllVisible}
                    className="text-[#8C6B32] dark:text-[#C29B57] hover:underline whitespace-nowrap"
                  >
                    Select All
                  </button>
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={deselectAll}
                      className="text-[#6B655D] dark:text-[#A39B8E] hover:underline whitespace-nowrap"
                    >
                      Deselect ({selectedIds.size})
                    </button>
                  )}
                </div>
              </div>

              {/* Selection Action Bar */}
              {selectedFiles.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F3EFE6] dark:bg-[#26221B] px-3 py-2 text-xs">
                  <span className="font-medium text-[#181715] dark:text-[#F4F0E8] tabular-nums">
                    {selectedFiles.length} selected
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedEnhanceable.length > 0 && (
                      <button
                        type="button"
                        disabled={enhancingBusy}
                        onClick={() => onEnhanceImages(selectedEnhanceable, 'natural')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#9E7B3E]/50 bg-white dark:bg-[#1E1C19] text-[#7E602D] dark:text-[#D5B272] font-medium hover:bg-[#FAF8F4] disabled:opacity-50"
                      >
                        {enhancingBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        Enhance ({selectedEnhanceable.length})
                      </button>
                    )}
                    {selectedRevertable.length > 0 && (
                      <button
                        type="button"
                        disabled={enhancingBusy}
                        onClick={() => onRevertImages(selectedRevertable)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#D8D0C2] dark:border-[#3A352E] bg-white dark:bg-[#1E1C19] text-[#6B655D] dark:text-[#A39B8E] font-medium hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Revert
                      </button>
                    )}
                    {selectedImages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onSendImagesToSlideshow(selectedImages)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] font-medium hover:opacity-90"
                      >
                        <ImagePlus className="h-3 w-3" />
                        Slideshow ({selectedImages.length})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDownloadSelectedZip(selectedFiles)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#D8D0C2] dark:border-[#3A352E] bg-white dark:bg-[#1E1C19] text-[#181715] dark:text-[#F4F0E8] font-medium"
                    >
                      <Download className="h-3 w-3" />
                      ZIP
                    </button>
                    <button
                      type="button"
                      onClick={() => onRequestDeleteFiles(selectedFiles)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 font-medium"
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Spatial Light Table OR Bounded Scroll File Grid/List */}
            {prefs.viewMode === 'light-table' ? (
              <LightTableView
                files={visibleFiles}
                onOpenLightbox={(f, openIn3D = false) => {
                  setActiveFileId(f.id);
                  setLightboxDepthMode(openIn3D);
                  setLightboxOpen(true);
                }}
                onSendToSlideshow={onSendImagesToSlideshow}
              />
            ) : (
            <div
              tabIndex={0}
              onKeyDown={handleGridKeyDown}
              onScroll={(e) => {
                if (remainingCount === 0) return;
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 280) {
                  setRenderLimit((prev) => Math.min(visibleFiles.length, prev + RENDER_PAGE_SIZE));
                }
              }}
              aria-label="Extracted files list"
              className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-3.5 md:max-h-[calc(100vh-290px)] overflow-y-auto focus:outline-none"
            >
              {visibleFiles.length === 0 ? (
                <div className="py-12 text-center">
                  <p className="text-sm font-medium text-[#181715] dark:text-[#F4F0E8]">
                    No files match this filter
                  </p>
                  <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
                    Clear your search query or switch folder selection.
                  </p>
                </div>
              ) : prefs.viewMode === 'grid' ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {renderedFiles.map((file) => {
                    const isSelected = selectedIds.has(file.id);
                    const isActive = activeFileId === file.id;
                    return (
                      <div
                        key={file.id}
                        onContextMenu={(e) => openContextMenu(e, file)}
                        className={`group relative rounded-xl border p-2 transition-colors [content-visibility:auto] [contain-intrinsic-size:180px_190px] ${
                          isActive
                            ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F7F3EB] dark:bg-[#25211B]'
                            : 'border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4]/70 dark:bg-[#161412] hover:border-[#C8BEA9] dark:hover:border-[#423D35]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                          <button
                            type="button"
                            onClick={() => toggleSelectFile(file.id)}
                            aria-label={isSelected ? `Deselect ${file.name}` : `Select ${file.name}`}
                            className="p-0.5 text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4 text-[#9E7B3E] dark:text-[#C29B57]" />
                            ) : (
                              <Square className="h-4 w-4" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={(e) => openContextMenu(e, file)}
                            aria-label={`Actions for ${file.name}`}
                            className="p-0.5 rounded text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#EAE3D5] dark:hover:bg-[#2B2720]"
                          >
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => setActiveFileId(file.id)}
                          onDoubleClick={() => {
                            setActiveFileId(file.id);
                            setLightboxOpen(true);
                          }}
                          className="w-full text-left"
                        >
                          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-[#EFE9DD] dark:bg-[#221F1A] flex items-center justify-center">
                            {file.category === 'image' && (file.thumbnailUrl || file.blobUrl) ? (
                              <img
                                src={file.thumbnailUrl || file.blobUrl}
                                alt={file.name}
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              renderFileIcon(file)
                            )}
                            {file.enhancedPreset && (
                              <span
                                title={`Enhanced (${file.enhancedPreset})`}
                                className="absolute top-1.5 right-1.5 inline-flex items-center justify-center rounded-full bg-black/65 p-1 text-[#E5C17A]"
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                              </span>
                            )}
                          </div>
                          <p className="mt-2 truncate text-xs font-medium text-[#181715] dark:text-[#F4F0E8]">
                            {file.name}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                            <span>{(file.extension || 'file').toUpperCase()}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatBytes(file.size)}</span>
                          </p>
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <ul className="divide-y divide-[#E5DFD3] dark:divide-[#2C2924]">
                  {renderedFiles.map((file) => {
                    const isSelected = selectedIds.has(file.id);
                    const isActive = activeFileId === file.id;
                    return (
                      <li
                        key={file.id}
                        onContextMenu={(e) => openContextMenu(e, file)}
                        className={`flex items-center justify-between gap-2 px-2 py-2 rounded-lg transition-colors ${
                          isActive
                            ? 'bg-[#F3EFE6] dark:bg-[#25211B]'
                            : 'hover:bg-[#FAF8F4] dark:hover:bg-[#181613]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => toggleSelectFile(file.id)}
                            aria-label={isSelected ? `Deselect ${file.name}` : `Select ${file.name}`}
                            className="text-[#6B655D] dark:text-[#A39B8E]"
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4 text-[#9E7B3E] dark:text-[#C29B57]" />
                            ) : (
                              <Square className="h-4 w-4" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => setActiveFileId(file.id)}
                            onDoubleClick={() => {
                              setActiveFileId(file.id);
                              setLightboxOpen(true);
                            }}
                            className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                          >
                            <div className="h-9 w-9 shrink-0 overflow-hidden rounded-md bg-[#EFE9DD] dark:bg-[#221F1A] flex items-center justify-center">
                              {file.category === 'image' && (file.thumbnailUrl || file.blobUrl) ? (
                                <img
                                  src={file.thumbnailUrl || file.blobUrl}
                                  alt={file.name}
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                renderFileIcon(file)
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-[#181715] dark:text-[#F4F0E8] flex items-center gap-1.5">
                                <span className="truncate">{file.name}</span>
                                {file.enhancedPreset && (
                                  <Sparkles className="h-3 w-3 shrink-0 text-[#9E7B3E] dark:text-[#C29B57]" />
                                )}
                              </p>
                              <p className="truncate text-[11px] font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                                {file.folderPath || 'Root'} · {formatBytes(file.size)}
                              </p>
                            </div>
                          </button>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onDownloadSingle(file)}
                            aria-label={`Download ${file.name}`}
                            className="p-1.5 rounded text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => openContextMenu(e, file)}
                            aria-label={`More actions for ${file.name}`}
                            className="p-1.5 rounded text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                          >
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {remainingCount > 0 && (
                <div className="mt-3 pt-3 border-t border-[#E5DFD3] dark:border-[#2C2924] flex justify-center">
                  <button
                    type="button"
                    onClick={() =>
                      setRenderLimit((prev) => Math.min(visibleFiles.length, prev + RENDER_PAGE_SIZE))
                    }
                    className="rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#141311] px-3.5 py-1.5 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57]"
                  >
                    Show more ({remainingCount} remaining)
                  </button>
                </div>
              )}
            </div>
            )}
          </div>

          {/* Right: Sticky Side-by-Side Media Previewer (hidden during full-width Light Table) */}
          {prefs.viewMode !== 'light-table' && (
            <div className="md:col-span-4 md:sticky md:top-[76px] self-start">
              <MediaPreviewer
                file={activeFile}
                enhancingBusy={enhancingBusy}
                onClose={() => setActiveFileId(null)}
                onOpenLightbox={() => {
                  setLightboxDepthMode(false);
                  setLightboxOpen(true);
                }}
                onRequestOriginal={(id) => {
                  void onHydrateFile?.(id, { includeOriginal: true, pinGroup: 'preview' });
                }}
                onDownload={onDownloadSingle}
                onEnhanceImage={(f, preset) => onEnhanceImages([f], preset)}
                onRevertImage={(f) => onRevertImages([f])}
                onAddToSlideshow={(f) => onSendImagesToSlideshow([f])}
                onUseAsAudio={onUseAudioInSlideshow}
              />
            </div>
          )}
        </div>
      )}

      {/* Compact Sticky Mobile Preview Trigger so preview never disappears down the page */}
      {activeFile && !lightboxOpen && (
        <div className="md:hidden fixed bottom-4 inset-x-4 z-30 flex items-center justify-between gap-3 rounded-xl border border-[#D8D0C2] dark:border-[#3A352E] bg-[#FAF8F4]/95 dark:bg-[#1E1C19]/95 backdrop-blur-md px-3.5 py-2.5 shadow-xl">
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-[#181715] dark:text-[#F4F0E8]">
              {activeFile.name}
            </p>
            <p className="text-[11px] font-mono text-[#6B655D] dark:text-[#A39B8E]">
              {formatBytes(activeFile.size)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-3 py-1.5 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] shrink-0"
          >
            <Expand className="h-3.5 w-3.5" />
            Open Preview
          </button>
        </div>
      )}

      {/* Fullscreen Lightbox Popup */}
      <LightboxModal
        file={lightboxOpen ? activeFile : null}
        files={visibleFiles}
        enhancingBusy={enhancingBusy}
        initialDepthMode={lightboxDepthMode}
        onSelectFile={(id) => setActiveFileId(id)}
        onClose={() => {
          setLightboxOpen(false);
          setLightboxDepthMode(false);
        }}
        onDownload={onDownloadSingle}
        onRequestOriginal={(id) => {
          void onHydrateFile?.(id, { includeOriginal: true, pinGroup: 'preview' });
        }}
        onEnhanceImage={(f, preset) => onEnhanceImages([f], preset)}
        onRevertImage={(f) => onRevertImages([f])}
        onAddToSlideshow={(f) => onSendImagesToSlideshow([f])}
        onUseAsAudio={onUseAudioInSlideshow}
      />

      {/* Floating File Context Menu */}
      {contextMenu && (
        <div
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-50 w-48 rounded-xl border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] py-1.5 shadow-xl text-xs"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setActiveFileId(contextMenu.file.id);
              setLightboxOpen(true);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
          >
            <Expand className="h-3.5 w-3.5" /> Open in Lightbox
          </button>

          {canEnhanceWorkspaceImage(contextMenu.file) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onEnhanceImages([contextMenu.file], 'natural');
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#8C6B32] dark:text-[#C29B57] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
            >
              <Sparkles className="h-3.5 w-3.5" /> Auto Enhance Photo
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onDownloadSingle(contextMenu.file);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
          >
            <Download className="h-3.5 w-3.5" /> Download
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenamingFile(contextMenu.file);
              setRenameValue(contextMenu.file.name);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
          >
            <Edit3 className="h-3.5 w-3.5" /> Rename
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMovingFile(contextMenu.file);
              setMoveTargetFolder(contextMenu.file.folderPath);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
          >
            <FolderInput className="h-3.5 w-3.5" /> Move to Folder
          </button>

          {contextMenu.file.category === 'image' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onSendImagesToSlideshow([contextMenu.file]);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#8C6B32] dark:text-[#C29B57] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
            >
              <ImagePlus className="h-3.5 w-3.5" /> Add to Slideshow
            </button>
          )}

          {contextMenu.file.category === 'audio' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onUseAudioInSlideshow(contextMenu.file);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#8C6B32] dark:text-[#C29B57] hover:bg-[#F3EFE6] dark:hover:bg-[#2A2620]"
            >
              <Music className="h-3.5 w-3.5" /> Use as Slideshow Audio
            </button>
          )}

          <div className="my-1 border-t border-[#E5DFD3] dark:border-[#2C2924]" />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onRequestDeleteFiles([contextMenu.file]);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        </div>
      )}

      {/* Rename Modal */}
      {renamingFile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Rename file"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (renameValue.trim()) {
                onRenameFile(renamingFile.id, renameValue.trim());
                setRenamingFile(null);
              }
            }}
            className="w-full max-w-sm rounded-xl border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#1E1C19] p-5 shadow-xl"
          >
            <h3 className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Rename File
            </h3>
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              autoFocus
              className="mt-3 w-full rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] px-3 py-2 text-sm text-[#181715] dark:text-[#F4F0E8]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenamingFile(null)}
                className="px-3.5 py-1.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium"
              >
                Save Name
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move to Folder Modal */}
      {movingFile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Move file to folder"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onMoveFile(movingFile.id, moveTargetFolder);
              setMovingFile(null);
            }}
            className="w-full max-w-sm rounded-xl border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#1E1C19] p-5 shadow-xl"
          >
            <h3 className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8]">
              Move "{movingFile.name}"
            </h3>
            <label className="mt-3 block text-xs text-[#6B655D] dark:text-[#A39B8E]">
              Destination Folder
            </label>
            <select
              value={moveTargetFolder}
              onChange={(e) => setMoveTargetFolder(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] px-3 py-2 text-sm text-[#181715] dark:text-[#F4F0E8]"
            >
              {allFolderPaths.map((path) => (
                <option key={path || 'root'} value={path}>
                  {path || 'All Files (Root)'}
                </option>
              ))}
            </select>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMovingFile(null)}
                className="px-3.5 py-1.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium"
              >
                Move File
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
});
