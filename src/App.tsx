import { AnimatePresence, motion } from 'motion/react';
import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from './components/AppShell';
import { BeamTransferModal } from './components/BeamTransferModal';
import { CloudVaultModal, type CloudVaultTab } from './components/CloudVaultModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { DashboardView } from './components/DashboardView';
import { LandingPage } from './components/LandingPage';
import { Navbar } from './components/Navbar';
import { OfflineIndicator } from './components/OfflineIndicator';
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
  createSafePreviewBlob,
  getFileExtension,
  getMimeType,
  sanitizeArchivePath,
} from './utils/archiveSecurity';
import { measureImageMetrics } from './utils/imageAnalysis';
import {
  canEnhanceWorkspaceImage,
  enhanceImageBytes,
  getImageProcessingConcurrency,
} from './utils/imageEnhance';
import { computeTotalSlideshowDuration } from './utils/magicArrange';
import { createSampleCreativeZip } from './utils/sampleArchive';
import {
  getHydrationBudget,
  type HydratedCacheEntry,
  HydrationLruCache,
} from './utils/fileHydration';
import {
  dehydrateWorkspaceFile,
  deleteWorkspaceFiles,
  estimateLocalStorageUsage,
  loadMetaValue,
  loadPreferencesSync,
  loadRecentArchives,
  loadSavedSlideshows,
  loadThemeSync,
  loadWorkspaceFileIndex,
  loadWorkspaceFilePayload,
  type OfflineIndexProgress,
  PersistedStudioState,
  resolveWorkspaceFileBytes,
  saveMetaValue,
  savePreferencesSync,
  saveRecentArchives,
  saveSavedSlideshows,
  saveThemeSync,
  saveWorkspaceFiles,
  saveWorkspaceFileThumbnail,
  updateWorkspaceFileMeta,
  upsertWorkspaceFiles,
} from './utils/storage';
import { applySlideshowTemplate, getSlideshowTemplate } from './utils/templates';
import {
  clearCloudVaultContents,
  type CloudStorageMode,
  type CloudVaultProgress,
  loadWorkspaceFromCloudVault,
  saveWorkspaceToCloudVault,
} from './utils/cloudVault';
import { createProgressThrottler, runConcurrentIndices } from './utils/transferPool';
import {
  buildZipArchive,
  extractZipArchive,
  generateImageThumbnail,
  triggerBlobDownload,
} from './utils/zipClient';
import { extractExifCaptureTimestamp } from './utils/exifDate';
import { extractBeamCodeFromSearch, type BeamReceivedFile } from './utils/p2pBeam';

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
      if (params.get('autostart') === '1' || extractBeamCodeFromSearch(window.location.search)) {
        return 'workspace';
      }
      if (params.get('view') === 'dashboard') return 'dashboard';
      if (params.get('view') === 'studio') return 'studio';
    }
    return 'landing';
  });

  const [beamInitialRoom, setBeamInitialRoom] = useState<string | null>(() =>
    typeof window !== 'undefined' ? extractBeamCodeFromSearch(window.location.search) : null
  );
  const [beamModalOpen, setBeamModalOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? Boolean(extractBeamCodeFromSearch(window.location.search)) : false
  );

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
  const [offlineIndexProgress, setOfflineIndexProgress] = useState<OfflineIndexProgress | null>(null);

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
  const zipAbortRef = useRef<AbortController | null>(null);
  const cloudAbortRef = useRef<AbortController | null>(null);
  const indexAbortRef = useRef<AbortController | null>(null);
  const lruRef = useRef<HydrationLruCache | null>(null);
  if (!lruRef.current) {
    lruRef.current = new HydrationLruCache(getHydrationBudget());
  }
  const persistedIdsRef = useRef<Set<string>>(new Set());
  const inflightHydrateRef = useRef<Map<string, Promise<WorkspaceFile | null>>>(new Map());
  const skipFirstStudioSaveRef = useRef(true);
  const filesRef = useRef<WorkspaceFile[]>([]);
  filesRef.current = files;
  const foldersRef = useRef<string[]>([]);
  foldersRef.current = explicitFolders;
  const prefsRef = useRef<WorkspacePreferences>(prefs);
  prefsRef.current = prefs;

  const applyLruEvictions = useCallback((evicted: HydratedCacheEntry[]) => {
    const safeIds = new Set(
      evicted.map((e) => e.id).filter((id) => persistedIdsRef.current.has(id))
    );
    if (safeIds.size === 0) return;

    const fallbackThumbById = new Map<string, string>();
    for (const f of filesRef.current) {
      if (safeIds.has(f.id) && f.thumbnailUrl) {
        fallbackThumbById.set(f.id, f.thumbnailUrl);
      }
    }

    setFiles((prev) => {
      let mutated = false;
      const next = prev.map((f) => {
        if (!safeIds.has(f.id)) return f;
        if (f.dataLoaded === false && !f.blobUrl && !f.originalData) return f;
        mutated = true;
        if (f.blobUrl && f.blobUrl !== f.thumbnailUrl) {
          URL.revokeObjectURL(f.blobUrl);
        }
        return dehydrateWorkspaceFile(f);
      });
      return mutated ? next : prev;
    });

    setSlides((prev) => {
      let mutated = false;
      const next = prev.map((s) => {
        if (!safeIds.has(s.fileId)) return s;
        const thumb = fallbackThumbById.get(s.fileId) ?? s.thumbnailUrl ?? '';
        if (s.url === thumb) return s;
        mutated = true;
        return { ...s, url: thumb };
      });
      return mutated ? next : prev;
    });
  }, []);

  const registerPersistedAndTrimRam = useCallback(
    (savedFiles: WorkspaceFile[]) => {
      const lru = lruRef.current!;
      const allEvicted: HydratedCacheEntry[] = [];
      for (const f of savedFiles) {
        persistedIdsRef.current.add(f.id);
        if (f.dataLoaded !== false && (f.data.byteLength > 0 || Boolean(f.blobUrl))) {
          const weight = f.data.byteLength + (f.originalData?.byteLength ?? 0);
          allEvicted.push(
            ...lru.put({
              id: f.id,
              bytes: weight,
              hasOriginal: Boolean(f.originalData),
              blobUrl: f.blobUrl,
            })
          );
        }
      }
      if (allEvicted.length > 0) {
        applyLruEvictions(allEvicted);
      }
    },
    [applyLruEvictions]
  );

  const setHydrationPins = useCallback(
    (group: string, ids: string[]) => {
      const lru = lruRef.current!;
      lru.setPinned(group, ids);
      const evicted = lru.evictIfNeeded();
      if (evicted.length > 0) {
        applyLruEvictions(evicted);
      }
    },
    [applyLruEvictions]
  );

  const ensureFileHydrated = useCallback(
    async (
      fileId: string,
      options?: { includeOriginal?: boolean; pinGroup?: string }
    ): Promise<WorkspaceFile | null> => {
      const lru = lruRef.current!;
      if (options?.pinGroup) {
        lru.setPinned(options.pinGroup, [fileId]);
      }

      const current = filesRef.current.find((f) => f.id === fileId);
      if (!current) return null;

      const needsOriginal = Boolean(
        options?.includeOriginal && current.hasOriginal && !current.originalData
      );
      if (current.dataLoaded !== false && current.blobUrl && !needsOriginal) {
        lru.touch(fileId);
        return current;
      }

      const inflightKey = `${fileId}:${needsOriginal ? 'orig' : 'main'}`;
      const existingPromise = inflightHydrateRef.current.get(inflightKey);
      if (existingPromise) return existingPromise;

      const loadPromise = (async (): Promise<WorkspaceFile | null> => {
        const payload = await loadWorkspaceFilePayload(fileId, {
          includeOriginal: Boolean(options?.includeOriginal),
        });
        if (!payload) return null;

        const latest = filesRef.current.find((f) => f.id === fileId);
        if (!latest) return null;

        const nextBlobUrl =
          latest.blobUrl ||
          URL.createObjectURL(
            createSafePreviewBlob(payload.data, latest.name, latest.mimeType)
          );
        const nextOriginal = payload.originalData ?? latest.originalData;
        const nextHasOriginal = Boolean(
          payload.hasOriginal || latest.hasOriginal || nextOriginal
        );

        const hydratedFile: WorkspaceFile = {
          ...latest,
          data: payload.data,
          blobUrl: nextBlobUrl,
          originalData: nextOriginal,
          originalSize: payload.originalSize ?? latest.originalSize,
          hasOriginal: nextHasOriginal,
          dataLoaded: true,
        };

        persistedIdsRef.current.add(fileId);

        setFiles((prev) => prev.map((f) => (f.id === fileId ? hydratedFile : f)));
        setSlides((prev) => {
          let changed = false;
          const next = prev.map((s) => {
            if (s.fileId !== fileId || s.url === nextBlobUrl) return s;
            changed = true;
            return { ...s, url: nextBlobUrl };
          });
          return changed ? next : prev;
        });

        const weight = payload.data.byteLength + (nextOriginal?.byteLength ?? 0);
        const evicted = lru.put({
          id: fileId,
          bytes: weight,
          hasOriginal: Boolean(nextOriginal),
          blobUrl: nextBlobUrl,
        });
        if (evicted.length > 0) {
          applyLruEvictions(evicted);
        }

        // Backfill a tiny 320px thumbnail once for legacy images that lack one
        if (
          latest.category === 'image' &&
          !latest.thumbnailUrl &&
          payload.data.byteLength > 0 &&
          payload.data.byteLength <= 30 * 1024 * 1024
        ) {
          void generateImageThumbnail(payload.data, latest.mimeType, {
            maxEdge: 320,
            quality: 0.78,
          })
            .then((thumb) => {
              if (!thumb) return;
              void saveWorkspaceFileThumbnail(fileId, thumb.data, thumb.mimeType, {
                width: thumb.width,
                height: thumb.height,
                luminance: thumb.luminance,
              });
              setFiles((prev) =>
                prev.map((f) =>
                  f.id === fileId && !f.thumbnailUrl
                    ? {
                        ...f,
                        thumbnailUrl: thumb.url,
                        thumbnailMimeType: thumb.mimeType,
                        width: f.width ?? thumb.width,
                        height: f.height ?? thumb.height,
                        luminance: f.luminance ?? thumb.luminance,
                      }
                    : f
                )
              );
            })
            .catch(() => {
              // Non-fatal thumbnail backfill failure
            });
        }

        return hydratedFile;
      })().finally(() => {
        inflightHydrateRef.current.delete(inflightKey);
      });

      inflightHydrateRef.current.set(inflightKey, loadPromise);
      return loadPromise;
    },
    [applyLruEvictions]
  );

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

  // Hydrate lightweight metadata & thumbnails from IndexedDB (never reads gigabytes of binary blobs on boot)
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    indexAbortRef.current = controller;
    const startedOnLanding = activeSection === 'landing';

    const timer = window.setTimeout(
      () => {
        (async () => {
          const [storedFolders, storedRecents, storedShows, storedStudio] =
            await Promise.all([
              loadMetaValue<string[]>('explicitFolders'),
              loadRecentArchives(),
              loadSavedSlideshows(),
              loadMetaValue<PersistedStudioState>('studioState'),
            ]);

          if (cancelled || controller.signal.aborted) return;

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

          const streamedStubs: WorkspaceFile[] = [];
          await loadWorkspaceFileIndex({
            signal: controller.signal,
            onProgress: (prog) => {
              if (!cancelled && !controller.signal.aborted) {
                setOfflineIndexProgress(prog);
              }
            },
            onBatch: (batch) => {
              if (cancelled || controller.signal.aborted) {
                batch.forEach((f) => {
                  if (f.blobUrl) URL.revokeObjectURL(f.blobUrl);
                  if (f.thumbnailUrl) URL.revokeObjectURL(f.thumbnailUrl);
                });
                return;
              }
              batch.forEach((f) => {
                persistedIdsRef.current.add(f.id);
                streamedStubs.push(f);
              });
              setFiles((prev) => {
                if (prev.length === 0) return [...batch];
                const seen = new Set(prev.map((p) => p.id));
                const fresh = batch.filter((b) => !seen.has(b.id));
                return fresh.length > 0 ? [...prev, ...fresh] : prev;
              });
            },
          });

          if (cancelled || controller.signal.aborted) {
            return;
          }

          if (storedStudio && storedStudio.slides.length > 0) {
            const fileMap = new Map(
              (streamedStubs.length > 0 ? streamedStubs : filesRef.current).map((f) => [f.id, f])
            );
            const restoredSlides: SlideItem[] = [];
            for (const meta of storedStudio.slides) {
              const match = fileMap.get(meta.fileId);
              if (match && match.category === 'image') {
                restoredSlides.push({
                  id: meta.id,
                  fileId: match.id,
                  name: match.name,
                  url: match.blobUrl || match.thumbnailUrl || '',
                  thumbnailUrl: match.thumbnailUrl,
                  folderPath: match.folderPath,
                  duration: meta.duration,
                  transition: meta.transition,
                  caption: meta.caption,
                  width: meta.width ?? match.width,
                  height: meta.height ?? match.height,
                  luminance: meta.luminance ?? match.luminance,
                  capturedAt: match.capturedAt,
                  lastModified: match.lastModified,
                });
              }
            }
            if (restoredSlides.length > 0) setSlides(restoredSlides);
          }

          setOfflineIndexProgress(null);
          setHydrated(true);
        })();
      },
      startedOnLanding ? 160 : 0
    );

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
      filesRef.current.forEach((f) => {
        if (f.blobUrl) URL.revokeObjectURL(f.blobUrl);
        if (f.thumbnailUrl) URL.revokeObjectURL(f.thumbnailUrl);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh storage usage estimate whenever file count or total size changes (debounced during batch streaming)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
      estimateLocalStorageUsage(totalBytes).then(setStorageStats);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [files]);

  // Debounced autosave of Studio state locally (prevents repeated audio buffer copies on every edit)
  useEffect(() => {
    if (!hydrated) return;
    if (skipFirstStudioSaveRef.current) {
      skipFirstStudioSaveRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      const now = Date.now();
      const audioCopy = audioTrack?.data
        ? (() => {
            if (
              audioTrack.data.buffer instanceof ArrayBuffer &&
              audioTrack.data.byteOffset === 0 &&
              audioTrack.data.byteLength === audioTrack.data.buffer.byteLength
            ) {
              return audioTrack.data.buffer;
            }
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
    }, 450);

    return () => window.clearTimeout(timer);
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

    const controller = new AbortController();
    zipAbortRef.current?.abort();
    zipAbortRef.current = controller;

    let workingFiles = [...filesRef.current];
    let workingFolders = [...foldersRef.current];
    const newlyAddedFiles: WorkspaceFile[] = [];
    const batchErrors: string[] = [];
    const createdRoots: string[] = [];
    const recentBatchEntries: RecentArchiveRecord[] = [];
    let lastReport: ArchiveSecurityReport | null = null;
    let totalExtractedCount = 0;
    let totalAutoEnhancedCount = 0;
    let totalThumbnailsCount = 0;

    for (let i = 0; i < queue.length; i++) {
      if (controller.signal.aborted) break;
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
        const result = await extractZipArchive(
          file,
          (prog) =>
            setProgress({
              ...prog,
              archiveIndex: i + 1,
              totalArchives: queue.length,
              archiveName: file.name,
            }),
          controller.signal
        );

        lastReport = result.report;
        totalThumbnailsCount += result.thumbnailsGenerated;

        if (!result.report.valid) {
          result.files.forEach((f) => {
            if (f.blobUrl) URL.revokeObjectURL(f.blobUrl);
            if (f.thumbnailUrl) URL.revokeObjectURL(f.thumbnailUrl);
          });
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

        if (prefsRef.current.autoEnhanceOnUpload && !controller.signal.aborted) {
          const enhanceTargets = preparedFiles.filter((f) =>
            canEnhanceWorkspaceImage(f)
          );
          if (enhanceTargets.length > 0) {
            const enhancedMap = new Map<string, WorkspaceFile>();
            let completedEnhance = 0;
            const emitEnhanceProgress = createProgressThrottler<ExtractionProgress>(
              (p) => setProgress(p),
              120
            );
            emitEnhanceProgress(
              {
                phase: 'enhancing',
                percent: 2,
                processedFiles: 0,
                totalFiles: enhanceTargets.length,
                currentFile: enhanceTargets[0].name,
                archiveIndex: i + 1,
                totalArchives: queue.length,
                archiveName: file.name,
              },
              true
            );

            await runConcurrentIndices(
              enhanceTargets.length,
              getImageProcessingConcurrency(),
              async (imgIdx) => {
                if (controller.signal.aborted) return;
                const target = enhanceTargets[imgIdx];
                try {
                  const res = await enhanceImageBytes(
                    target.data,
                    target.mimeType,
                    'natural',
                    { maxEdge: 2400, quality: 0.88 }
                  );
                  const freshThumb = await generateImageThumbnail(res.data, res.mimeType);
                  if (target.blobUrl) URL.revokeObjectURL(target.blobUrl);
                  if (freshThumb && target.thumbnailUrl) {
                    URL.revokeObjectURL(target.thumbnailUrl);
                  }
                  enhancedMap.set(target.id, {
                    ...target,
                    originalData: target.data,
                    originalSize: target.size,
                    hasOriginal: true,
                    data: res.data,
                    dataLoaded: true,
                    size: res.data.byteLength,
                    mimeType: res.mimeType,
                    blobUrl: res.blobUrl,
                    width: res.width,
                    height: res.height,
                    thumbnailData: freshThumb?.data ?? target.thumbnailData,
                    thumbnailMimeType: freshThumb?.mimeType ?? target.thumbnailMimeType,
                    thumbnailUrl: freshThumb?.url ?? target.thumbnailUrl,
                    luminance: freshThumb?.luminance ?? target.luminance,
                    enhancedPreset: 'natural',
                  });
                  totalAutoEnhancedCount += 1;
                } catch {
                  // Keep original image cleanly if canvas enhancement fails on edge codec
                }
                completedEnhance += 1;
                emitEnhanceProgress(
                  {
                    phase: 'enhancing',
                    percent: Math.round((completedEnhance / enhanceTargets.length) * 100),
                    processedFiles: completedEnhance,
                    totalFiles: enhanceTargets.length,
                    currentFile: target.name,
                    archiveIndex: i + 1,
                    totalArchives: queue.length,
                    archiveName: file.name,
                  },
                  completedEnhance === enhanceTargets.length
                );
              },
              controller.signal
            ).catch(() => {
              // Ignore cancellation rejection inside enhance pool
            });
            preparedFiles = preparedFiles.map(
              (f) => enhancedMap.get(f.id) ?? f
            );
          }
        }

        if (controller.signal.aborted) {
          preparedFiles.forEach((f) => {
            if (f.blobUrl) URL.revokeObjectURL(f.blobUrl);
            if (f.thumbnailUrl) URL.revokeObjectURL(f.thumbnailUrl);
          });
          break;
        }

        newlyAddedFiles.push(...preparedFiles);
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
        if (controller.signal.aborted) {
          break;
        }
        batchErrors.push(
          `${file.name}: ${
            err instanceof Error
              ? err.message
              : 'Could not unpack this ZIP file. It may be corrupted or unsupported.'
          }`
        );
      }
    }

    if (zipAbortRef.current === controller) {
      zipAbortRef.current = null;
    }
    setProgress(null);
    if (lastReport) setSecurityReport(lastReport);

    if (createdRoots.length > 0) {
      setFiles(workingFiles);
      setExplicitFolders(workingFolders);
      // Persist newly added files in yielded batches, then trim surplus RAM above device LRU cap
      void Promise.all([
        upsertWorkspaceFiles(newlyAddedFiles).then((savedOk) => {
          if (savedOk) registerPersistedAndTrimRam(newlyAddedFiles);
        }),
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

      const thumbNote =
        totalThumbnailsCount > 0
          ? ` · ${totalThumbnailsCount} thumbnail${totalThumbnailsCount === 1 ? '' : 's'} cached`
          : '';
      const enhanceNote =
        totalAutoEnhancedCount > 0
          ? ` · ${totalAutoEnhancedCount} photo${totalAutoEnhancedCount === 1 ? '' : 's'} auto-enhanced`
          : '';
      const folderPreview =
        createdRoots.length === 1
          ? `folder "${createdRoots[0]}"`
          : `${createdRoots.length} folders (${createdRoots.join(', ')})`;

      setStatusMessage(
        `Merged ${totalExtractedCount} file${totalExtractedCount === 1 ? '' : 's'} into ${folderPreview}${thumbNote}${enhanceNote} · Saved offline.`
      );
    } else if (controller.signal.aborted) {
      setStatusMessage('Archive extraction cancelled.');
    }

    if (batchErrors.length > 0) {
      setErrorMessage(batchErrors.join(' | '));
    }
  }, [registerPersistedAndTrimRam]);

  const handleCancelExtraction = useCallback(() => {
    zipAbortRef.current?.abort();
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

        await runConcurrentIndices(
          validTargets.length,
          getImageProcessingConcurrency(),
          async (idx) => {
            const file = validTargets[idx];
            const cleanSource = await resolveWorkspaceFileBytes(file, {
              preferOriginal: Boolean(file.hasOriginal || file.originalData),
            });
            const cleanOriginalSize = file.originalSize ?? cleanSource.byteLength;
            const res = await enhanceImageBytes(cleanSource, file.mimeType, preset, {
              maxEdge: validTargets.length === 1 ? 3200 : 2400,
              quality: validTargets.length === 1 ? 0.9 : 0.88,
            });

            const freshThumb = await generateImageThumbnail(res.data, res.mimeType);
            if (file.blobUrl) URL.revokeObjectURL(file.blobUrl);
            if (freshThumb && file.thumbnailUrl) URL.revokeObjectURL(file.thumbnailUrl);

            const updated: WorkspaceFile = {
              ...file,
              originalData: cleanSource,
              originalSize: cleanOriginalSize,
              hasOriginal: true,
              data: res.data,
              dataLoaded: true,
              size: res.data.byteLength,
              mimeType: res.mimeType,
              blobUrl: res.blobUrl,
              width: res.width,
              height: res.height,
              thumbnailData: freshThumb?.data ?? file.thumbnailData,
              thumbnailMimeType: freshThumb?.mimeType ?? file.thumbnailMimeType,
              thumbnailUrl: freshThumb?.url ?? file.thumbnailUrl,
              luminance: freshThumb?.luminance ?? file.luminance,
              enhancedPreset: preset,
            };
            updatedMap.set(file.id, updated);
            slideUrlUpdates.set(file.id, res.blobUrl);
          }
        );

        const nextFiles = filesRef.current.map((f) => updatedMap.get(f.id) ?? f);
        setFiles(nextFiles);
        const updatedList = Array.from(updatedMap.values());
        void upsertWorkspaceFiles(updatedList).then((savedOk) => {
          if (savedOk) registerPersistedAndTrimRam(updatedList);
        });

        if (slideUrlUpdates.size > 0) {
          setSlides((prev) =>
            prev.map((s) => {
              const updated = updatedMap.get(s.fileId);
              return updated
                ? {
                    ...s,
                    url: updated.blobUrl!,
                    thumbnailUrl: updated.thumbnailUrl ?? s.thumbnailUrl,
                    luminance: updated.luminance ?? s.luminance,
                  }
                : s;
            })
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
    [registerPersistedAndTrimRam]
  );

  const handleRevertImages = useCallback(
    async (targets: WorkspaceFile[]) => {
      const revertable = targets.filter((f) => Boolean(f.hasOriginal || f.originalData));
      if (revertable.length === 0) return;

      const updatedMap = new Map<string, WorkspaceFile>();
      const slideUrlUpdates = new Map<string, string>();

      for (const file of revertable) {
        let orig = file.originalData;
        if (!orig) {
          const loaded = await loadWorkspaceFilePayload(file.id, { includeOriginal: true });
          orig = loaded?.originalData;
        }
        if (!orig) continue;

        const origMime = getMimeType(file.name);
        const blobUrl = URL.createObjectURL(createSafePreviewBlob(orig, file.name, origMime));
        const freshThumb = await generateImageThumbnail(orig, origMime);
        if (file.blobUrl) URL.revokeObjectURL(file.blobUrl);
        if (freshThumb && file.thumbnailUrl) URL.revokeObjectURL(file.thumbnailUrl);

        updatedMap.set(file.id, {
          ...file,
          data: orig,
          dataLoaded: true,
          size: file.originalSize ?? orig.byteLength,
          mimeType: origMime,
          blobUrl,
          thumbnailData: freshThumb?.data ?? file.thumbnailData,
          thumbnailMimeType: freshThumb?.mimeType ?? file.thumbnailMimeType,
          thumbnailUrl: freshThumb?.url ?? file.thumbnailUrl,
          luminance: freshThumb?.luminance ?? file.luminance,
          originalData: undefined,
          originalSize: undefined,
          hasOriginal: false,
          enhancedPreset: undefined,
        });
        slideUrlUpdates.set(file.id, blobUrl);
      }

      if (updatedMap.size === 0) return;

      const nextFiles = filesRef.current.map((f) => updatedMap.get(f.id) ?? f);
      setFiles(nextFiles);
      const updatedList = Array.from(updatedMap.values());
      void upsertWorkspaceFiles(updatedList).then((savedOk) => {
        if (savedOk) registerPersistedAndTrimRam(updatedList);
      });

      if (slideUrlUpdates.size > 0) {
        setSlides((prev) =>
          prev.map((s) => {
            const updated = updatedMap.get(s.fileId);
            return updated
              ? {
                  ...s,
                  url: updated.blobUrl!,
                  thumbnailUrl: updated.thumbnailUrl ?? s.thumbnailUrl,
                  luminance: updated.luminance ?? s.luminance,
                }
              : s;
          })
        );
      }

      setStatusMessage(
        updatedMap.size === 1
          ? `Restored original pixels for "${revertable[0].name}".`
          : `Restored originals for ${updatedMap.size} photos.`
      );
    },
    [registerPersistedAndTrimRam]
  );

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
      let changed: WorkspaceFile | null = null;
      const next = prev.map((f) => {
        if (f.id !== fileId) return f;
        const updated = computeUpdatedPath(f.folderPath, newName);
        changed = {
          ...f,
          name: updated.name,
          path: updated.path,
          extension: getFileExtension(updated.name),
          category: detectMediaCategory(updated.name),
          mimeType: getMimeType(updated.name),
        };
        return changed;
      });
      if (changed) void updateWorkspaceFileMeta([changed]);
      return next;
    });
    setStatusMessage('File renamed and persisted locally.');
  }, []);

  const handleMoveFile = useCallback((fileId: string, targetFolder: string) => {
    setFiles((prev) => {
      let changed: WorkspaceFile | null = null;
      const next = prev.map((f) => {
        if (f.id !== fileId) return f;
        const updated = computeUpdatedPath(f.folderPath, f.name, targetFolder);
        changed = {
          ...f,
          folderPath: updated.folderPath,
          path: updated.path,
        };
        return changed;
      });
      if (changed) void updateWorkspaceFileMeta([changed]);
      return next;
    });
    setStatusMessage(
      targetFolder ? `Moved file to "${targetFolder}".` : 'Moved file to root.'
    );
  }, []);

  const handleDownloadSingle = useCallback(async (file: WorkspaceFile) => {
    try {
      const bytes = await resolveWorkspaceFileBytes(file);
      const source =
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.slice().buffer;
      const blob = new Blob([source], { type: file.mimeType });
      triggerBlobDownload(blob, file.name);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Unable to download "${file.name}".`
      );
    }
  }, []);

  const handleDownloadZipSubset = useCallback(
    async (subset: WorkspaceFile[], zipFilename: string) => {
      if (subset.length === 0) return;
      try {
        setPackingProgress(2);
        const resolved: Array<{ path: string; data: Uint8Array }> = [];
        for (let i = 0; i < subset.length; i++) {
          const f = subset[i];
          const bytes = await resolveWorkspaceFileBytes(f);
          resolved.push({ path: f.path, data: bytes });
          if (i % 10 === 9 || i === subset.length - 1) {
            setPackingProgress(2 + Math.round(((i + 1) / subset.length) * 18));
            await new Promise<void>((r) => setTimeout(r, 0));
          }
        }
        const blob = await buildZipArchive(resolved, (pct) =>
          setPackingProgress(20 + Math.round(pct * 0.8))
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
        targets.forEach((t) => {
          if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
          if (t.thumbnailUrl) URL.revokeObjectURL(t.thumbnailUrl);
          lruRef.current?.delete(t.id);
          persistedIdsRef.current.delete(t.id);
        });

        setFiles((prev) => {
          const next = prev.filter((f) => !targetIds.has(f.id));
          void deleteWorkspaceFiles(Array.from(targetIds));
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
        indexAbortRef.current?.abort();
        setOfflineIndexProgress(null);
        lruRef.current?.clear();
        persistedIdsRef.current.clear();
        filesRef.current.forEach((f) => {
          if (f.blobUrl) URL.revokeObjectURL(f.blobUrl);
          if (f.thumbnailUrl) URL.revokeObjectURL(f.thumbnailUrl);
        });
        setFiles([]);
        setExplicitFolders([]);
        setSlides([]);
        void saveWorkspaceFiles([]);
        void saveMetaValue('explicitFolders', []);
        setStatusMessage('Workspace cache cleared.');
        setConfirmState(null);
      },
    });
  }, []);

  const addWorkspaceImagesToSlideshow = useCallback(
    async (imgFiles: WorkspaceFile[], openStudio = true) => {
      const validImages = imgFiles.filter((f) => f.category === 'image');
      if (validImages.length === 0) return;

      const template = getSlideshowTemplate(studioTemplateId);
      const newSlides: SlideItem[] = await Promise.all(
        validImages.map(async (f, idx) => {
          const previewSrc = f.blobUrl || f.thumbnailUrl || '';
          const metrics =
            f.width && f.height && typeof f.luminance === 'number'
              ? { width: f.width, height: f.height, luminance: f.luminance }
              : previewSrc
                ? await measureImageMetrics(previewSrc)
                : { width: 1600, height: 1200, luminance: 0.5 };
          return {
            id: `slide-${f.id}-${Date.now()}-${idx}`,
            fileId: f.id,
            name: f.name,
            url: previewSrc,
            thumbnailUrl: f.thumbnailUrl,
            folderPath: f.folderPath,
            duration: template.defaultDuration,
            transition: template.transitions[idx % template.transitions.length],
            caption: f.name.replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' '),
            width: metrics.width,
            height: metrics.height,
            luminance: metrics.luminance,
            capturedAt: f.capturedAt,
            lastModified: f.lastModified,
          };
        })
      );

      setSlides((prev) => [...prev, ...newSlides]);
      if (openStudio) setActiveSection('studio');
      // Eagerly hydrate only the first newly added slide for crisp preview without bloating RAM
      if (validImages[0] && validImages[0].dataLoaded === false) {
        void ensureFileHydrated(validImages[0].id, { pinGroup: 'studio' });
      }
    },
    [studioTemplateId, ensureFileHydrated]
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
        const blobUrl = URL.createObjectURL(createSafePreviewBlob(buf, raw.name, mimeType));
        const capturedAt =
          mimeType === 'image/jpeg'
            ? extractExifCaptureTimestamp(buf, mimeType) ?? undefined
            : undefined;
        const thumb = await generateImageThumbnail(buf, mimeType);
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
          capturedAt,
          width: thumb?.width,
          height: thumb?.height,
          luminance: thumb?.luminance,
          data: buf,
          blobUrl,
          thumbnailData: thumb?.data,
          thumbnailMimeType: thumb?.mimeType,
          thumbnailUrl: thumb?.url,
        });
      }

      if (addedFiles.length > 0) {
        setFiles((prev) => {
          const next = [...prev, ...addedFiles];
          void upsertWorkspaceFiles(addedFiles).then((savedOk) => {
            if (savedOk) registerPersistedAndTrimRam(addedFiles);
          });
          return next;
        });
        await addWorkspaceImagesToSlideshow(addedFiles, false);
      }
    },
    [addWorkspaceImagesToSlideshow, registerPersistedAndTrimRam]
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

  const handleSelectWorkspaceAudio = useCallback(async (file: WorkspaceFile) => {
    try {
      const bytes = await resolveWorkspaceFileBytes(file);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy.buffer], { type: file.mimeType }));
      setAudioTrack((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return {
          id: `ws-audio-${file.id}`,
          name: file.name,
          mimeType: file.mimeType,
          size: copy.byteLength,
          data: copy,
          url,
        };
      });
      setActiveSection('studio');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Unable to load audio "${file.name}".`
      );
    }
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
        if (match && match.category === 'image') {
          restored.push({
            id: s.id,
            fileId: match.id,
            name: match.name,
            url: match.blobUrl || match.thumbnailUrl || '',
            thumbnailUrl: match.thumbnailUrl,
            duration: s.duration,
            transition: s.transition,
            caption: s.caption,
            width: s.width ?? match.width,
            height: s.height ?? match.height,
            luminance: s.luminance ?? match.luminance,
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

    try {
      const entries: Array<{ path: string; data: Uint8Array }> = [];
      for (let idx = 0; idx < originFiles.length; idx++) {
        const f = originFiles[idx];
        const data = await resolveWorkspaceFileBytes(f, {
          preferOriginal: Boolean(f.hasOriginal || f.originalData),
        });
        entries.push({
          path: `${String(idx + 1).padStart(2, '0')}-${f.name}`,
          data,
        });
      }
      const blob = await buildZipArchive(entries);
      triggerBlobDownload(
        blob,
        `${studioTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'slideshow'}-originals.zip`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to pack slideshow originals.'
      );
    }
  }, [files, slides, studioTitle]);

  const openCloudVaultModal = useCallback(
    (tab?: CloudVaultTab) => {
      setCloudModalTab(tab ?? (filesRef.current.length > 0 ? 'save' : 'unlock'));
      setCloudModalOpen(true);
    },
    []
  );

  const openBeamModal = useCallback(() => {
    setBeamInitialRoom(null);
    setBeamModalOpen(true);
  }, []);

  const handleReceiveBeamFiles = useCallback(
    async (received: BeamReceivedFile[]) => {
      const zipBatch: File[] = [];
      const directRecords: WorkspaceFile[] = [];

      for (const item of received) {
        const copy = new Uint8Array(item.bytes.byteLength);
        copy.set(item.bytes);
        const lower = item.name.toLowerCase();
        if (lower.endsWith('.zip') || item.mimeType === 'application/zip') {
          zipBatch.push(new File([copy.buffer], item.name, { type: 'application/zip' }));
          continue;
        }

        const pathCheck = sanitizeArchivePath(`beamed/${item.name}`);
        const fallbackName = item.name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'file.bin';
        const safePath =
          pathCheck.safe && pathCheck.sanitizedPath
            ? pathCheck.sanitizedPath
            : `beamed/${Date.now()}-${fallbackName}`;
        const name = safePath.split('/').pop() || fallbackName;
        const ext = getFileExtension(name);
        const mimeType = getMimeType(name) || item.mimeType;
        const category = detectMediaCategory(name);
        const blobUrl = URL.createObjectURL(createSafePreviewBlob(copy, name, mimeType));
        const now = Date.now();
        let thumbnailData: Uint8Array | undefined;
        let thumbnailMimeType: string | undefined;
        let thumbnailUrl: string | undefined;
        let width: number | undefined;
        let height: number | undefined;
        let luminance: number | undefined;
        let capturedAt: number | undefined;

        if (category === 'image') {
          capturedAt = extractExifCaptureTimestamp(copy, mimeType) ?? undefined;
          try {
            const thumb = await generateImageThumbnail(copy, mimeType, {
              maxEdge: 320,
              quality: 0.78,
            });
            if (thumb) {
              thumbnailData = thumb.data;
              thumbnailMimeType = thumb.mimeType;
              width = thumb.width;
              height = thumb.height;
              luminance = thumb.luminance;
              thumbnailUrl = thumb.url;
            }
          } catch {
            // Fall back to full blobUrl
          }
        }

        directRecords.push({
          id: `beam-${now}-${Math.random().toString(36).slice(2, 8)}`,
          name,
          path: safePath,
          folderPath: 'beamed',
          extension: ext,
          size: copy.byteLength,
          category,
          mimeType,
          lastModified: now,
          data: copy,
          blobUrl,
          thumbnailData,
          thumbnailMimeType,
          thumbnailUrl,
          capturedAt,
          width,
          height,
          luminance,
        });
      }

      if (directRecords.length > 0) {
        let nextTotalBytes = directRecords.reduce((acc, rec) => acc + rec.size, 0);
        setFiles((prev) => {
          const next = [...prev, ...directRecords];
          nextTotalBytes = next.reduce((acc, rec) => acc + rec.size, 0);
          return next;
        });
        setExplicitFolders((prev) => mergeFolderLists(prev, ['beamed']));
        const savedOk = await upsertWorkspaceFiles(directRecords);
        if (savedOk) registerPersistedAndTrimRam(directRecords);
        const stats = await estimateLocalStorageUsage(nextTotalBytes);
        setStorageStats(stats);
        setStatusMessage(
          `Received ${directRecords.length} file${directRecords.length === 1 ? '' : 's'} via P2P Beam (SHA-256 verified) · Saved offline in "beamed".`
        );
      }

      if (zipBatch.length > 0) {
        await handleExtractZipFiles(zipBatch);
      }
    },
    [handleExtractZipFiles, registerPersistedAndTrimRam]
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

        const prevLen = filesRef.current.length;
        const filesToPersist = mergeIntoExisting ? nextFiles.slice(prevLen) : nextFiles;
        void Promise.all([
          (mergeIntoExisting
            ? upsertWorkspaceFiles(filesToPersist)
            : (() => {
                lruRef.current?.clear();
                persistedIdsRef.current.clear();
                return saveWorkspaceFiles(filesToPersist);
              })()
          ).then((savedOk) => {
            if (savedOk) registerPersistedAndTrimRam(filesToPersist);
          }),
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
    [slides.length, registerPersistedAndTrimRam]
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
          storageQuotaBytes={storageStats.quotaBytes}
          linkedVaultUsername={linkedVaultUsername}
          onToggleSidebar={() =>
            updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })
          }
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onNavigate={handleNavigate}
          onUploadTrigger={() => zipInputRef.current?.click()}
          onOpenCloudVault={() => openCloudVaultModal()}
          onOpenBeam={openBeamModal}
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
                  onCancelExtraction={handleCancelExtraction}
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
                  offlineIndexProgress={offlineIndexProgress}
                  onHydrateFile={ensureFileHydrated}
                  onSetHydrationPins={setHydrationPins}
                  onOpenCloudVault={openCloudVaultModal}
                  onOpenBeam={openBeamModal}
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
                  onHydrateFile={ensureFileHydrated}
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
        onOpenBeam={() => {
          setCloudModalOpen(false);
          setBeamInitialRoom(null);
          setBeamModalOpen(true);
        }}
      />

      <BeamTransferModal
        open={beamModalOpen}
        initialRoomCode={beamInitialRoom}
        workspaceFiles={files}
        onClose={() => {
          setBeamModalOpen(false);
          setBeamInitialRoom(null);
        }}
        onReceiveFiles={handleReceiveBeamFiles}
      />

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        confirmLabel={confirmState?.confirmLabel}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />

      <OfflineIndicator />
    </div>
  );
}
