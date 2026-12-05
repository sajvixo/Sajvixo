import { AnimatePresence, motion } from 'motion/react';
import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from './components/AppShell';
import { CloudVaultModal, type CloudVaultTab } from './components/CloudVaultModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { DashboardView } from './components/DashboardView';
import { LandingPage } from './components/LandingPage';
import { Navbar } from './components/Navbar';
import { SlideshowStudio } from './components/SlideshowStudio';
import { WorkspaceView } from './components/WorkspaceView';
import type {
  AppSection,
  ArchiveSecurityReport,
  AspectRatio,
  AudioTrack,
  EnhancePreset,
  ExtractionProgress,
  RecentArchiveRecord,
  SavedSlideshowRecord,
  SlideItem,
  SlideshowTemplateId,
  ThemeMode,
  WorkspaceFile,
  WorkspacePreferences,
} from './types/workspace';
import { mergeFolderLists, scopeArchiveToFolder } from './utils/archiveMerge';
import {
  computeUpdatedPath,
  detectMediaCategory,
  getFileExtension,
  getMimeType,
  sanitizeArchivePath,
} from './utils/archiveSecurity';
import { measureImageMetrics } from './utils/imageAnalysis';
import { canEnhanceWorkspaceImage, enhanceImageBytes } from './utils/imageEnhance';
import { computeTotalSlideshowDuration } from './utils/magicArrange';
import { createSampleCreativeZip } from './utils/sampleArchive';
import {
  estimateLocalStorageUsage,
  loadMetaValue,
  loadPreferencesSync,
  loadRecentArchives,
  loadSavedSlideshows,
  loadThemeSync,
  loadWorkspaceFiles,
  PersistedStudioState,
  saveMetaValue,
  savePreferencesSync,
  saveRecentArchives,
  saveSavedSlideshows,
  saveThemeSync,
  saveWorkspaceFiles,
} from './utils/storage';
import { applySlideshowTemplate, getSlideshowTemplate } from './utils/templates';
import {
  clearCloudVaultContents,
  type CloudStorageMode,
  type CloudVaultProgress,
  loadWorkspaceFromCloudVault,
  saveWorkspaceToCloudVault,
} from './utils/cloudVault';
import {
  buildZipArchive,
  extractZipArchive,
  triggerBlobDownload,
} from './utils/zipClient';

type ConfirmState = {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
} | null;

export default function App() {
  const [activeSection, setActiveSection] = useState<AppSection>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') return 'workspace';
      if (params.get('view') === 'dashboard') return 'dashboard';
      if (params.get('view') === 'studio') return 'studio';
    }
    return 'landing';
  });

  const [theme, setTheme] = useState<ThemeMode>(() => loadThemeSync());
  const [prefs, setPrefs] = useState<WorkspacePreferences>(() => loadPreferencesSync());

  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [explicitFolders, setExplicitFolders] = useState<string[]>([]);
  const [recentArchives, setRecentArchives] = useState<RecentArchiveRecord[]>([]);
  const [savedSlideshows, setSavedSlideshows] = useState<SavedSlideshowRecord[]>([]);
  const [storageStats, setStorageStats] = useState({
    usedBytes: 0,
    quotaBytes: 500 * 1024 * 1024,
    percent: 0,
  });

  const [progress, setProgress] = useState<ExtractionProgress | null>(null);
  const [packingProgress, setPackingProgress] = useState<number | null>(null);
  const [enhancingBusy, setEnhancingBusy] = useState(false);
  const [securityReport, setSecurityReport] = useState<ArchiveSecurityReport | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Slideshow Studio state
  const [studioTitle, setStudioTitle] = useState('Atelier Monograph');
  const [studioTemplateId, setStudioTemplateId] =
    useState<SlideshowTemplateId>('cinematic-memories');
  const [slides, setSlides] = useState<SlideItem[]>([]);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    () => loadPreferencesSync().defaultAspectRatio
  );
  const [audioTrack, setAudioTrack] = useState<AudioTrack | null>(null);
  const [musicVolume, setMusicVolume] = useState(0.8);
  const [autosavedAt, setAutosavedAt] = useState<number | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const [confirmState, setConfirmState] = useState<ConfirmState>(null);

  // Cloud Vault cross-device state (never persists secret key)
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const [cloudModalTab, setCloudModalTab] = useState<CloudVaultTab>('save');
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudProgress, setCloudProgress] = useState<CloudVaultProgress | null>(null);
  const [cloudLastSavedAt, setCloudLastSavedAt] = useState<number | null>(null);
  const [linkedVaultUsername, setLinkedVaultUsername] = useState<string | null>(() => {
    try {
      return localStorage.getItem('sajvixo_vault_handle');
    } catch {
      return null;
    }
  });

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const cloudAbortRef = useRef<AbortController | null>(null);
  const filesRef = useRef<WorkspaceFile[]>([]);
  filesRef.current = files;
  const foldersRef = useRef<string[]>([]);
  foldersRef.current = explicitFolders;
  const prefsRef = useRef<WorkspacePreferences>(prefs);
  prefsRef.current = prefs;

  // Apply light/dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveThemeSync(theme);
  }, [theme]);

  // Hydrate workspace, recents, and studio state from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [storedFiles, storedFolders, storedRecents, storedShows, storedStudio] =
        await Promise.all([
          loadWorkspaceFiles(),
          loadMetaValue<string[]>('explicitFolders'),
          loadRecentArchives(),
          loadSavedSlideshows(),
          loadMetaValue<PersistedStudioState>('studioState'),
        ]);

      if (cancelled) {
        storedFiles.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));
        return;
      }

      setFiles(storedFiles);
      setExplicitFolders(storedFolders ?? []);
      setRecentArchives(storedRecents);
      setSavedSlideshows(storedShows);

      if (storedStudio) {
        if (storedStudio.title) setStudioTitle(storedStudio.title);
        if (storedStudio.templateId) setStudioTemplateId(storedStudio.templateId);
        if (storedStudio.aspectRatio) setAspectRatio(storedStudio.aspectRatio);
        if (typeof storedStudio.musicVolume === 'number') {
          setMusicVolume(storedStudio.musicVolume);
        }
        if (storedStudio.updatedAt) setAutosavedAt(storedStudio.updatedAt);

        const fileMap = new Map(storedFiles.map((f) => [f.id, f]));
        const restoredSlides: SlideItem[] = [];
        for (const meta of storedStudio.slides) {
          const match = fileMap.get(meta.fileId);
          if (match?.blobUrl) {
            restoredSlides.push({
              id: meta.id,
              fileId: match.id,
              name: match.name,
              url: match.blobUrl,
              duration: meta.duration,
              transition: meta.transition,
              caption: meta.caption,
              width: meta.width,
              height: meta.height,
              luminance: meta.luminance,
            });
          }
        }
        if (restoredSlides.length > 0) setSlides(restoredSlides);

        if (storedStudio.audioData && storedStudio.audioName) {
          const audioBytes = new Uint8Array(storedStudio.audioData);
          const mime = storedStudio.audioMimeType || 'audio/mpeg';
          const url = URL.createObjectURL(new Blob([audioBytes], { type: mime }));
          setAudioTrack({
            id: `restored-audio-${Date.now()}`,
            name: storedStudio.audioName,
            mimeType: mime,
            size: audioBytes.byteLength,
            data: audioBytes,
            url,
          });
        }
      }

      setHydrated(true);
    })();

    return () => {
      cancelled = true;
      filesRef.current.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));
    };
  }, []);

  // Refresh storage usage estimate whenever files change
  useEffect(() => {
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    estimateLocalStorageUsage(totalBytes).then(setStorageStats);
  }, [files]);

  // Autosave Studio state locally
  useEffect(() => {
    if (!hydrated) return;
    const now = Date.now();
    const audioCopy = audioTrack?.data
      ? (() => {
          const c = new Uint8Array(audioTrack.data.byteLength);
          c.set(audioTrack.data);
          return c.buffer;
        })()
      : undefined;

    const payload: PersistedStudioState = {
      title: studioTitle,
      templateId: studioTemplateId,
      aspectRatio,
      musicVolume,
      slides: slides.map((s) => ({
        id: s.id,
        fileId: s.fileId,
        duration: s.duration,
        transition: s.transition,
        caption: s.caption,
        width: s.width,
        height: s.height,
        luminance: s.luminance,
      })),
      audioName: audioTrack?.name,
      audioMimeType: audioTrack?.mimeType,
      audioData: audioCopy,
      updatedAt: now,
    };

    saveMetaValue('studioState', payload).then(() => setAutosavedAt(now));
  }, [
    hydrated,
    studioTitle,
    studioTemplateId,
    slides,
    aspectRatio,
    musicVolume,
    audioTrack,
  ]);

  const updatePrefs = useCallback((patch: Partial<WorkspacePreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePreferencesSync(next);
      return next;
    });
  }, []);

  const handleNavigate = useCallback((section: AppSection, anchorId?: string) => {
    setActiveSection(section);
    if (section === 'landing' && anchorId) {
      setTimeout(() => {
        const el = document.getElementById(anchorId);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleExtractZipFiles = useCallback(async (input: File | File[] | FileList) => {
    const queue: File[] =
      input instanceof File
        ? [input]
        : Array.from(input).filter(Boolean);

    if (queue.length === 0) return;

    setErrorMessage(null);
    setStatusMessage(null);
    setSecurityReport(null);
    setActiveSection('workspace');

    let workingFiles = [...filesRef.current];
    let workingFolders = [...foldersRef.current];
    const batchErrors: string[] = [];
    const createdRoots: string[] = [];
    const recentBatchEntries: RecentArchiveRecord[] = [];
    let lastReport: ArchiveSecurityReport | null = null;
    let totalExtractedCount = 0;
    let totalAutoEnhancedCount = 0;

    for (let i = 0; i < queue.length; i++) {
      const file = queue[i];
      const isZip =
        file.name.toLowerCase().endsWith('.zip') ||
        file.type === 'application/zip' ||
        file.type === 'application/x-zip-compressed';

      if (!isZip) {
        batchErrors.push(`"${file.name}" is not a .zip archive.`);
        continue;
      }

      if (file.size > 150 * 1024 * 1024) {
        setStatusMessage(
          `Large archive "${file.name}" (${(file.size / (1024 * 1024)).toFixed(1)} MB) — extracting in Web Worker...`
        );
      }

      try {
        const result = await extractZipArchive(file, (prog) =>
          setProgress({
            ...prog,
            archiveIndex: i + 1,
            totalArchives: queue.length,
            archiveName: file.name,
          })
        );

        lastReport = result.report;

        if (!result.report.valid) {
          result.files.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));
          batchErrors.push(
            `${file.name}: ${
              result.report.warnings[0]?.message ||
              'Failed security validation and was blocked.'
            }`
          );
          continue;
        }

        const scoped = scopeArchiveToFolder(
          result.files,
          result.folders,
          file.name,
          workingFiles,
          workingFolders
        );

        let preparedFiles = scoped.files;

        if (prefsRef.current.autoEnhanceOnUpload) {
          const enhanceTargets = preparedFiles.filter((f) =>
            canEnhanceWorkspaceImage(f)
          );
          if (enhanceTargets.length > 0) {
            const enhancedMap = new Map<string, WorkspaceFile>();
            for (let imgIdx = 0; imgIdx < enhanceTargets.length; imgIdx++) {
              const target = enhanceTargets[imgIdx];
              setProgress({
                phase: 'enhancing',
                percent: Math.round(((imgIdx + 1) / enhanceTargets.length) * 100),
                processedFiles: imgIdx + 1,
                totalFiles: enhanceTargets.length,
                currentFile: target.name,
                archiveIndex: i + 1,
                totalArchives: queue.length,
                archiveName: file.name,
              });
              try {
                const res = await enhanceImageBytes(
                  target.data,
                  target.mimeType,
                  'natural'
                );
                if (target.blobUrl) URL.revokeObjectURL(target.blobUrl);
                enhancedMap.set(target.id, {
                  ...target,
                  originalData: target.data,
                  originalSize: target.size,
                  data: res.data,
                  size: res.data.byteLength,
                  mimeType: res.mimeType,
                  blobUrl: res.blobUrl,
                  enhancedPreset: 'natural',
                });
                totalAutoEnhancedCount += 1;
              } catch {
                // Keep original image cleanly if canvas enhancement fails on edge codec
              }
            }
            preparedFiles = preparedFiles.map(
              (f) => enhancedMap.get(f.id) ?? f
            );
          }
        }

        workingFiles = [...workingFiles, ...preparedFiles];
        workingFolders = mergeFolderLists(workingFolders, scoped.folders);
        createdRoots.push(scoped.rootFolder);
        totalExtractedCount += preparedFiles.length;

        const archiveTotalSize = preparedFiles.reduce((sum, f) => sum + f.size, 0);
        recentBatchEntries.push({
          id: `arch-${Date.now()}-${i}`,
          archiveName: file.name,
          fileCount: preparedFiles.length,
          totalSize: archiveTotalSize,
          openedAt: Date.now(),
          foldersCount: scoped.folders.length,
        });
      } catch (err) {
        batchErrors.push(
          `${file.name}: ${
            err instanceof Error
              ? err.message
              : 'Could not unpack this ZIP file. It may be corrupted or unsupported.'
          }`
        );
      }
    }

    setProgress(null);
    if (lastReport) setSecurityReport(lastReport);

    if (createdRoots.length > 0) {
      setFiles(workingFiles);
      setExplicitFolders(workingFolders);
      await Promise.all([
        saveWorkspaceFiles(workingFiles),
        saveMetaValue('explicitFolders', workingFolders),
      ]);

      setRecentArchives((prev) => {
        const uploadedNames = new Set(recentBatchEntries.map((r) => r.archiveName));
        const next = [
          ...recentBatchEntries.reverse(),
          ...prev.filter((r) => !uploadedNames.has(r.archiveName)),
        ].slice(0, 10);
        saveRecentArchives(next);
        return next;
      });

      const enhanceNote =
        totalAutoEnhancedCount > 0
          ? ` · ${totalAutoEnhancedCount} photo${totalAutoEnhancedCount === 1 ? '' : 's'} auto-enhanced`
          : '';
      const folderPreview =
        createdRoots.length === 1
          ? `folder "${createdRoots[0]}"`
          : `${createdRoots.length} folders (${createdRoots.join(', ')})`;

      setStatusMessage(
        `Merged ${totalExtractedCount} file${totalExtractedCount === 1 ? '' : 's'} into ${folderPreview}${enhanceNote}.`
      );
    }

    if (batchErrors.length > 0) {
      setErrorMessage(batchErrors.join(' | '));
    }
  }, []);

  const handleLoadSampleArchive = useCallback(async () => {
    try {
      setErrorMessage(null);
      setActiveSection('workspace');
      setProgress({
        phase: 'reading',
        percent: 10,
        processedFiles: 0,
        totalFiles: 8,
        currentFile: 'Building sample archive...',
      });
      const sampleZip = await createSampleCreativeZip();
      await handleExtractZipFiles([sampleZip]);
    } catch (err) {
      setProgress(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load sample archive.'
      );
    }
  }, [handleExtractZipFiles]);

  const handleEnhanceImages = useCallback(
    async (targets: WorkspaceFile[], preset: EnhancePreset = 'natural') => {
      const validTargets = targets.filter((f) => canEnhanceWorkspaceImage(f));
      if (validTargets.length === 0) return;

      setEnhancingBusy(true);
      setErrorMessage(null);

      try {
        const updatedMap = new Map<string, WorkspaceFile>();
        const slideUrlUpdates = new Map<string, string>();

        for (const file of validTargets) {
          const cleanSource = file.originalData ?? file.data;
          const cleanOriginalSize = file.originalSize ?? file.size;
          const res = await enhanceImageBytes(cleanSource, file.mimeType, preset);

          if (file.blobUrl) URL.revokeObjectURL(file.blobUrl);

          const updated: WorkspaceFile = {
            ...file,
            originalData: cleanSource,
            originalSize: cleanOriginalSize,
            data: res.data,
            size: res.data.byteLength,
            mimeType: res.mimeType,
            blobUrl: res.blobUrl,
            enhancedPreset: preset,
          };
          updatedMap.set(file.id, updated);
          slideUrlUpdates.set(file.id, res.blobUrl);
        }

        const nextFiles = filesRef.current.map((f) => updatedMap.get(f.id) ?? f);
        setFiles(nextFiles);
        await saveWorkspaceFiles(nextFiles);

        if (slideUrlUpdates.size > 0) {
          setSlides((prev) =>
            prev.map((s) =>
              slideUrlUpdates.has(s.fileId)
                ? { ...s, url: slideUrlUpdates.get(s.fileId)! }
                : s
            )
          );
        }

        setStatusMessage(
          validTargets.length === 1
            ? `Enhanced "${validTargets[0].name}" (${preset} preset).`
            : `Enhanced ${validTargets.length} photos (${preset} preset).`
        );
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to enhance selected photo(s).'
        );
      } finally {
        setEnhancingBusy(false);
      }
    },
    []
  );

  const handleRevertImages = useCallback(async (targets: WorkspaceFile[]) => {
    const revertable = targets.filter((f) => Boolean(f.originalData));
    if (revertable.length === 0) return;

    const updatedMap = new Map<string, WorkspaceFile>();
    const slideUrlUpdates = new Map<string, string>();

    for (const file of revertable) {
      const orig = file.originalData!;
      const origMime = getMimeType(file.name);
      const copy = new Uint8Array(orig.byteLength);
      copy.set(orig);
      const blobUrl = URL.createObjectURL(new Blob([copy], { type: origMime }));
      if (file.blobUrl) URL.revokeObjectURL(file.blobUrl);

      updatedMap.set(file.id, {
        ...file,
        data: orig,
        size: file.originalSize ?? orig.byteLength,
        mimeType: origMime,
        blobUrl,
        originalData: undefined,
        originalSize: undefined,
        enhancedPreset: undefined,
      });
      slideUrlUpdates.set(file.id, blobUrl);
    }

    const nextFiles = filesRef.current.map((f) => updatedMap.get(f.id) ?? f);
    setFiles(nextFiles);
    await saveWorkspaceFiles(nextFiles);

    if (slideUrlUpdates.size > 0) {
      setSlides((prev) =>
        prev.map((s) =>
          slideUrlUpdates.has(s.fileId)
            ? { ...s, url: slideUrlUpdates.get(s.fileId)! }
            : s
        )
      );
    }

    setStatusMessage(
      revertable.length === 1
        ? `Restored original pixels for "${revertable[0].name}".`
        : `Restored originals for ${revertable.length} photos.`
    );
  }, []);

  const handleCreateFolder = useCallback(
    (rawPath: string) => {
      const check = sanitizeArchivePath(rawPath);
      if (!check.safe) {
        setErrorMessage(`Invalid folder name: ${check.reason}`);
        return;
      }
      setExplicitFolders((prev) => {
        if (prev.includes(check.sanitizedPath)) return prev;
        const next = [...prev, check.sanitizedPath];
        saveMetaValue('explicitFolders', next);
        return next;
      });
      setStatusMessage(`Created folder "${check.sanitizedPath}".`);
    },
    []
  );

  const handleRenameFile = useCallback((fileId: string, newName: string) => {
    setFiles((prev) => {
      const next = prev.map((f) => {
        if (f.id !== fileId) return f;
        const updated = computeUpdatedPath(f.folderPath, newName);
        return {
          ...f,
          name: updated.name,
          path: updated.path,
          extension: getFileExtension(updated.name),
          category: detectMediaCategory(updated.name),
          mimeType: getMimeType(updated.name),
        };
      });
      saveWorkspaceFiles(next);
      return next;
    });
    setStatusMessage('File renamed and persisted locally.');
  }, []);

  const handleMoveFile = useCallback((fileId: string, targetFolder: string) => {
    setFiles((prev) => {
      const next = prev.map((f) => {
        if (f.id !== fileId) return f;
        const updated = computeUpdatedPath(f.folderPath, f.name, targetFolder);
        return {
          ...f,
          folderPath: updated.folderPath,
          path: updated.path,
        };
      });
      saveWorkspaceFiles(next);
      return next;
    });
    setStatusMessage(
      targetFolder ? `Moved file to "${targetFolder}".` : 'Moved file to root.'
    );
  }, []);

  const handleDownloadSingle = useCallback((file: WorkspaceFile) => {
    const copy = new Uint8Array(file.data.byteLength);
    copy.set(file.data);
    const blob = new Blob([copy.buffer], { type: file.mimeType });
    triggerBlobDownload(blob, file.name);
  }, []);

  const handleDownloadZipSubset = useCallback(
    async (subset: WorkspaceFile[], zipFilename: string) => {
      if (subset.length === 0) return;
      try {
        setPackingProgress(5);
        const blob = await buildZipArchive(
          subset.map((f) => ({ path: f.path, data: f.data })),
          (pct) => setPackingProgress(pct)
        );
        triggerBlobDownload(blob, zipFilename);
        setStatusMessage(`Created and downloaded "${zipFilename}".`);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to build ZIP archive.');
      } finally {
        setPackingProgress(null);
      }
    },
    []
  );

  const handleRequestDeleteFiles = useCallback((targets: WorkspaceFile[]) => {
    if (targets.length === 0) return;
    setConfirmState({
      title: targets.length === 1 ? `Delete "${targets[0].name}"?` : `Delete ${targets.length} files?`,
      description:
        'These extracted files will be removed from your browser workspace and local cache. Your original archive on disk is untouched.',
      confirmLabel: 'Delete Files',
      onConfirm: () => {
        const targetIds = new Set(targets.map((t) => t.id));
        targets.forEach((t) => t.blobUrl && URL.revokeObjectURL(t.blobUrl));

        setFiles((prev) => {
          const next = prev.filter((f) => !targetIds.has(f.id));
          saveWorkspaceFiles(next);
          return next;
        });
        setSlides((prev) => prev.filter((s) => !targetIds.has(s.fileId)));
        setStatusMessage(`Removed ${targets.length} file(s) from workspace.`);
        setConfirmState(null);
      },
    });
  }, []);

  const handleClearWorkspaceRequest = useCallback(() => {
    setConfirmState({
      title: 'Clear Workspace Cache?',
      description:
        'This removes all extracted files and folders from local IndexedDB storage. Saved slideshow templates and history stay intact unless removed separately.',
      confirmLabel: 'Clear Workspace',
      onConfirm: () => {
        filesRef.current.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));
        setFiles([]);
        setExplicitFolders([]);
        setSlides([]);
        saveWorkspaceFiles([]);
        saveMetaValue('explicitFolders', []);
        setStatusMessage('Workspace cache cleared.');
        setConfirmState(null);
      },
    });
  }, []);

  const addWorkspaceImagesToSlideshow = useCallback(
    async (imgFiles: WorkspaceFile[], openStudio = true) => {
      const validImages = imgFiles.filter((f) => f.category === 'image' && f.blobUrl);
      if (validImages.length === 0) return;

      const template = getSlideshowTemplate(studioTemplateId);
      const newSlides: SlideItem[] = await Promise.all(
        validImages.map(async (f, idx) => {
          const metrics = await measureImageMetrics(f.blobUrl!);
          return {
            id: `slide-${f.id}-${Date.now()}-${idx}`,
            fileId: f.id,
            name: f.name,
            url: f.blobUrl!,
            duration: template.defaultDuration,
            transition: template.transitions[idx % template.transitions.length],
            caption: f.name.replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' '),
            width: metrics.width,
            height: metrics.height,
            luminance: metrics.luminance,
          };
        })
      );

      setSlides((prev) => [...prev, ...newSlides]);
      if (openStudio) setActiveSection('studio');
    },
    [studioTemplateId]
  );

  const handleAddDirectImages = useCallback(
    async (fileList: FileList) => {
      const addedFiles: WorkspaceFile[] = [];
      const now = Date.now();

      for (let i = 0; i < fileList.length; i++) {
        const raw = fileList[i];
        if (!raw.type.startsWith('image/')) continue;
        const buf = new Uint8Array(await raw.arrayBuffer());
        const mimeType = raw.type || getMimeType(raw.name);
        const blobUrl = URL.createObjectURL(new Blob([buf], { type: mimeType }));
        addedFiles.push({
          id: `img-${now}-${i}-${Math.random().toString(36).slice(2, 7)}`,
          name: raw.name,
          path: `studio-uploads/${raw.name}`,
          folderPath: 'studio-uploads',
          extension: getFileExtension(raw.name),
          size: raw.size,
          category: 'image',
          mimeType,
          lastModified: raw.lastModified || now,
          data: buf,
          blobUrl,
        });
      }

      if (addedFiles.length > 0) {
        setFiles((prev) => {
          const next = [...prev, ...addedFiles];
          saveWorkspaceFiles(next);
          return next;
        });
        await addWorkspaceImagesToSlideshow(addedFiles, false);
      }
    },
    [addWorkspaceImagesToSlideshow]
  );

  const handleUploadAudioFile = useCallback(async (file: File) => {
    const buf = new Uint8Array(await file.arrayBuffer());
    const mime = file.type || getMimeType(file.name);
    const url = URL.createObjectURL(new Blob([buf], { type: mime }));
    setAudioTrack((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return {
        id: `audio-${Date.now()}`,
        name: file.name,
        mimeType: mime,
        size: file.size,
        data: buf,
        url,
      };
    });
  }, []);

  const handleSelectWorkspaceAudio = useCallback((file: WorkspaceFile) => {
    const copy = new Uint8Array(file.data.byteLength);
    copy.set(file.data);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: file.mimeType }));
    setAudioTrack((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return {
        id: `ws-audio-${file.id}`,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        data: copy,
        url,
      };
    });
    setActiveSection('studio');
  }, []);

  const handleApplyTemplate = useCallback(
    (tplId: SlideshowTemplateId) => {
      setStudioTemplateId(tplId);
      const result = applySlideshowTemplate(slides, tplId);
      setAspectRatio(result.template.aspectRatio);
      setSlides(result.slides);
    },
    [slides]
  );

  const handleSaveSlideshowProject = useCallback(() => {
    if (slides.length === 0) return;
    const record: SavedSlideshowRecord = {
      id: `show-${Date.now()}`,
      title: studioTitle.trim() || 'Untitled Slideshow',
      templateId: studioTemplateId,
      aspectRatio,
      slideCount: slides.length,
      totalDuration: computeTotalSlideshowDuration(slides),
      updatedAt: Date.now(),
      musicVolume,
      slides: slides.map((s) => ({
        id: s.id,
        fileId: s.fileId,
        name: s.name,
        duration: s.duration,
        transition: s.transition,
        caption: s.caption,
        width: s.width,
        height: s.height,
        luminance: s.luminance,
      })),
    };

    setSavedSlideshows((prev) => {
      const next = [record, ...prev.filter((r) => r.title !== record.title)].slice(0, 10);
      saveSavedSlideshows(next);
      return next;
    });
  }, [slides, studioTitle, studioTemplateId, aspectRatio, musicVolume]);

  const handleLoadSavedSlideshow = useCallback(
    (record: SavedSlideshowRecord) => {
      const fileMap = new Map(files.map((f) => [f.id, f]));
      const restored: SlideItem[] = [];
      for (const s of record.slides) {
        const match = fileMap.get(s.fileId);
        if (match?.blobUrl) {
          restored.push({
            id: s.id,
            fileId: match.id,
            name: match.name,
            url: match.blobUrl,
            duration: s.duration,
            transition: s.transition,
            caption: s.caption,
            width: s.width,
            height: s.height,
            luminance: s.luminance,
          });
        }
      }
      setStudioTitle(record.title);
      setStudioTemplateId(record.templateId);
      setAspectRatio(record.aspectRatio);
      setMusicVolume(record.musicVolume);
      setSlides(restored);
      setActiveSection('studio');
      if (restored.length === 0) {
        setStatusMessage(
          'Source photos for this saved slideshow are no longer in Workspace cache. Add new photos to continue.'
        );
      }
    },
    [files]
  );

  const handleDeleteSavedSlideshow = useCallback((record: SavedSlideshowRecord) => {
    setConfirmState({
      title: `Delete "${record.title}"?`,
      description: 'This saved slideshow project will be removed from Recent Slideshows.',
      confirmLabel: 'Delete Project',
      onConfirm: () => {
        setSavedSlideshows((prev) => {
          const next = prev.filter((s) => s.id !== record.id);
          saveSavedSlideshows(next);
          return next;
        });
        setConfirmState(null);
      },
    });
  }, []);

  const handleDownloadSlideshowOriginals = useCallback(async () => {
    const fileMap = new Map(files.map((f) => [f.id, f]));
    const originFiles = slides
      .map((s) => fileMap.get(s.fileId))
      .filter((f): f is WorkspaceFile => Boolean(f));
    if (originFiles.length === 0) return;

    const blob = await buildZipArchive(
      originFiles.map((f, idx) => ({
        path: `${String(idx + 1).padStart(2, '0')}-${f.name}`,
        data: f.originalData ?? f.data,
      }))
    );
    triggerBlobDownload(blob, `${studioTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'slideshow'}-originals.zip`);
  }, [files, slides, studioTitle]);

  const openCloudVaultModal = useCallback(
    (tab?: CloudVaultTab) => {
      setCloudModalTab(tab ?? (filesRef.current.length > 0 ? 'save' : 'unlock'));
      setCloudModalOpen(true);
    },
    []
  );

  const handleCancelCloudOperation = useCallback(() => {
    cloudAbortRef.current?.abort();
  }, []);

  const handleSaveCloudVault = useCallback(
    async ({
      username,
      secretKey,
      storageMode,
      skipHeavyMedia,
      selectedRootFolders,
    }: {
      username: string;
      secretKey: string;
      storageMode: CloudStorageMode;
      skipHeavyMedia: boolean;
      selectedRootFolders?: string[];
    }) => {
      cloudAbortRef.current?.abort();
      const controller = new AbortController();
      cloudAbortRef.current = controller;

      setCloudBusy(true);
      setCloudProgress({
        phase: storageMode === 'optimized' ? 'optimizing' : 'packing',
        percent: 4,
        detail:
          storageMode === 'optimized'
            ? 'Preparing web-optimized photo sync...'
            : 'Preparing streaming workspace snapshot...',
      });
      try {
        const result = await saveWorkspaceToCloudVault({
          username,
          secretKey,
          files: filesRef.current,
          explicitFolders: foldersRef.current,
          studioTitle,
          studioTemplateId,
          aspectRatio,
          musicVolume,
          slides,
          audioTrack,
          storageMode,
          skipHeavyMedia,
          selectedRootFolders,
          signal: controller.signal,
          onProgress: setCloudProgress,
        });
        setLinkedVaultUsername(result.normalizedUsername);
        setCloudLastSavedAt(Date.now());
        try {
          localStorage.setItem('sajvixo_vault_handle', result.normalizedUsername);
        } catch {
          // Ignore storage fallback
        }
        const notes: string[] = [];
        if (result.optimizedImagesCount > 0) {
          notes.push(`${result.optimizedImagesCount} photo(s) web-optimized`);
        }
        if (result.skippedHeavyFiles > 0) {
          notes.push(`${result.skippedHeavyFiles} media file(s) >50 MB skipped`);
        }
        const extraNote = notes.length > 0 ? ` · ${notes.join(', ')}` : '';
        setStatusMessage(
          `Saved encrypted Cloud Vault "@${result.normalizedUsername}" persistently (${result.chunkCount} slices${extraNote}).`
        );
      } finally {
        if (cloudAbortRef.current === controller) {
          cloudAbortRef.current = null;
        }
        setCloudBusy(false);
        setCloudProgress(null);
      }
    },
    [studioTitle, studioTemplateId, aspectRatio, musicVolume, slides, audioTrack]
  );

  const handleUnlockCloudVault = useCallback(
    async ({
      username,
      secretKey,
      mergeIntoExisting,
    }: {
      username: string;
      secretKey: string;
      mergeIntoExisting: boolean;
    }) => {
      cloudAbortRef.current?.abort();
      const controller = new AbortController();
      cloudAbortRef.current = controller;

      setCloudBusy(true);
      setCloudProgress({
        phase: 'downloading',
        percent: 6,
        detail: 'Connecting to Cloud Vault...',
      });
      try {
        const restored = await loadWorkspaceFromCloudVault({
          username,
          secretKey,
          signal: controller.signal,
          onProgress: setCloudProgress,
        });

        let nextFiles: WorkspaceFile[];
        let nextFolders: string[];

        if (mergeIntoExisting) {
          const existingIds = new Set(filesRef.current.map((f) => f.id));
          const dedupedIncoming = restored.files.map((f) =>
            existingIds.has(f.id)
              ? { ...f, id: `${f.id}-cloud-${Date.now()}` }
              : f
          );
          nextFiles = [...filesRef.current, ...dedupedIncoming];
          nextFolders = mergeFolderLists(foldersRef.current, restored.explicitFolders);
        } else {
          filesRef.current.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));
          nextFiles = restored.files;
          nextFolders = restored.explicitFolders;
        }

        setFiles(nextFiles);
        setExplicitFolders(nextFolders);

        if (!mergeIntoExisting || slides.length === 0) {
          setStudioTitle(restored.studio.title);
          setStudioTemplateId(restored.studio.templateId);
          setAspectRatio(restored.studio.aspectRatio);
          setMusicVolume(restored.studio.musicVolume);
          setSlides(restored.studio.slides);
          setAudioTrack((prev) => {
            if (prev?.url) URL.revokeObjectURL(prev.url);
            return restored.studio.audioTrack;
          });
        }

        await Promise.all([
          saveWorkspaceFiles(nextFiles),
          saveMetaValue('explicitFolders', nextFolders),
        ]);

        setLinkedVaultUsername(restored.normalizedUsername);
        try {
          localStorage.setItem('sajvixo_vault_handle', restored.normalizedUsername);
        } catch {
          // Ignore
        }

        setStatusMessage(
          `Unlocked Cloud Vault "@${restored.normalizedUsername}" — restored ${restored.files.length} file(s) and ${restored.studio.slides.length} slide(s).`
        );
        setActiveSection('workspace');
      } finally {
        if (cloudAbortRef.current === controller) {
          cloudAbortRef.current = null;
        }
        setCloudBusy(false);
        setCloudProgress(null);
      }
    },
    [slides.length]
  );

  const handleClearCloudVault = useCallback(
    async ({ username, secretKey }: { username: string; secretKey: string }) => {
      setCloudBusy(true);
      setCloudProgress({
        phase: 'finalizing',
        percent: 50,
        detail: 'Clearing Cloud Vault...',
      });
      try {
        await clearCloudVaultContents({ username, secretKey });
        setCloudLastSavedAt(null);
        setStatusMessage(`Cleared Cloud Vault "@${username.trim().toLowerCase()}".`);
      } finally {
        setCloudBusy(false);
        setCloudProgress(null);
      }
    },
    []
  );

  const workspaceImages = useMemo(
    () => files.filter((f) => f.category === 'image'),
    [files]
  );
  const workspaceAudioFiles = useMemo(
    () => files.filter((f) => f.category === 'audio'),
    [files]
  );

  return (
    <div className="min-h-screen bg-[#FAF8F4] dark:bg-[#141311] text-[#181715] dark:text-[#F4F0E8] transition-colors">
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        multiple
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          if (e.target.files && e.target.files.length > 0) {
            handleExtractZipFiles(Array.from(e.target.files));
          }
          e.target.value = '';
        }}
      />

      <Navbar
        activeSection={activeSection}
        onNavigate={handleNavigate}
        onUploadTrigger={() => zipInputRef.current?.click()}
      />

      {activeSection === 'landing' ? (
        <main>
          <LandingPage
            onOpenWorkspace={() => handleNavigate('workspace')}
            onOpenDashboard={() => handleNavigate('dashboard')}
            onOpenStudio={() => handleNavigate('studio')}
            onLoadSample={handleLoadSampleArchive}
            onNavigate={handleNavigate}
          />
        </main>
      ) : (
        <AppShell
          activeSection={activeSection}
          sidebarCollapsed={prefs.sidebarCollapsed}
          theme={theme}
          fileCount={files.length}
          slideCount={slides.length}
          storageUsedBytes={storageStats.usedBytes}
          linkedVaultUsername={linkedVaultUsername}
          onToggleSidebar={() =>
            updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })
          }
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onNavigate={handleNavigate}
          onUploadTrigger={() => zipInputRef.current?.click()}
          onOpenCloudVault={() => openCloudVaultModal()}
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={activeSection}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              {activeSection === 'dashboard' && (
                <DashboardView
                  files={files}
                  recentArchives={recentArchives}
                  savedSlideshows={savedSlideshows}
                  storageStats={storageStats}
                  linkedVaultUsername={linkedVaultUsername}
                  onUploadZipFiles={handleExtractZipFiles}
                  onUploadTrigger={() => zipInputRef.current?.click()}
                  onLoadSample={handleLoadSampleArchive}
                  onOpenWorkspace={() => handleNavigate('workspace')}
                  onOpenStudio={(tplId) => {
                    if (tplId) handleApplyTemplate(tplId);
                    handleNavigate('studio');
                  }}
                  onOpenCloudVault={openCloudVaultModal}
                  onLoadSavedSlideshow={handleLoadSavedSlideshow}
                  onDeleteSavedSlideshow={handleDeleteSavedSlideshow}
                  onClearWorkspaceRequest={handleClearWorkspaceRequest}
                />
              )}

              {activeSection === 'workspace' && (
                <WorkspaceView
                  files={files}
                  explicitFolders={explicitFolders}
                  prefs={prefs}
                  progress={progress}
                  packingProgress={packingProgress}
                  enhancingBusy={enhancingBusy}
                  securityReport={securityReport}
                  errorMessage={errorMessage}
                  statusMessage={statusMessage}
                  onDismissError={() => setErrorMessage(null)}
                  onDismissStatus={() => setStatusMessage(null)}
                  onUpdatePrefs={updatePrefs}
                  onUploadZipFiles={handleExtractZipFiles}
                  onUploadTrigger={() => zipInputRef.current?.click()}
                  onLoadSample={handleLoadSampleArchive}
                  onCreateFolder={handleCreateFolder}
                  onRenameFile={handleRenameFile}
                  onMoveFile={handleMoveFile}
                  onDownloadSingle={handleDownloadSingle}
                  onDownloadSelectedZip={(selected) =>
                    handleDownloadZipSubset(selected, 'sajvixo-selected.zip')
                  }
                  onRebuildFullZip={() =>
                    handleDownloadZipSubset(files, 'sajvixo-workspace.zip')
                  }
                  onRequestDeleteFiles={handleRequestDeleteFiles}
                  onClearWorkspaceRequest={handleClearWorkspaceRequest}
                  onEnhanceImages={handleEnhanceImages}
                  onRevertImages={handleRevertImages}
                  onSendImagesToSlideshow={(imgs) => addWorkspaceImagesToSlideshow(imgs, true)}
                  onUseAudioInSlideshow={handleSelectWorkspaceAudio}
                  linkedVaultUsername={linkedVaultUsername}
                  onOpenCloudVault={openCloudVaultModal}
                />
              )}

              {activeSection === 'studio' && (
                <SlideshowStudio
                  projectTitle={studioTitle}
                  slides={slides}
                  aspectRatio={aspectRatio}
                  templateId={studioTemplateId}
                  audioTrack={audioTrack}
                  musicVolume={musicVolume}
                  autosavedAt={autosavedAt}
                  workspaceImages={workspaceImages}
                  workspaceAudioFiles={workspaceAudioFiles}
                  onChangeTitle={setStudioTitle}
                  onUpdateSlides={setSlides}
                  onChangeAspectRatio={setAspectRatio}
                  onApplyTemplate={handleApplyTemplate}
                  onSetAudioTrack={setAudioTrack}
                  onChangeMusicVolume={setMusicVolume}
                  onSaveProject={handleSaveSlideshowProject}
                  onAddWorkspaceImages={(imgs) => addWorkspaceImagesToSlideshow(imgs, false)}
                  onAddDirectImages={handleAddDirectImages}
                  onUploadAudioFile={handleUploadAudioFile}
                  onSelectWorkspaceAudio={handleSelectWorkspaceAudio}
                  onDownloadOriginalsZip={handleDownloadSlideshowOriginals}
                  onRequestClearSlides={() =>
                    setConfirmState({
                      title: 'Clear all slides?',
                      description:
                        'All slides will be removed from the current timeline. Your original files in the Workspace remain untouched.',
                      confirmLabel: 'Clear Timeline',
                      onConfirm: () => {
                        setSlides([]);
                        setConfirmState(null);
                      },
                    })
                  }
                  onGoToWorkspace={() => handleNavigate('workspace')}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </AppShell>
      )}

      <CloudVaultModal
        open={cloudModalOpen}
        initialTab={cloudModalTab}
        linkedUsername={linkedVaultUsername}
        files={files}
        slides={slides}
        busy={cloudBusy}
        progress={cloudProgress}
        lastSavedAt={cloudLastSavedAt}
        onClose={() => setCloudModalOpen(false)}
        onCancelOperation={handleCancelCloudOperation}
        onSaveVault={handleSaveCloudVault}
        onUnlockVault={handleUnlockCloudVault}
        onClearVault={handleClearCloudVault}
      />

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        confirmLabel={confirmState?.confirmLabel}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
