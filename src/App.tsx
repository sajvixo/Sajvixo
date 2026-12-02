import { AnimatePresence, motion } from 'motion/react';
import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from './components/AppShell';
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
  ExtractionProgress,
  RecentArchiveRecord,
  SavedSlideshowRecord,
  SlideItem,
  SlideshowTemplateId,
  ThemeMode,
  WorkspaceFile,
  WorkspacePreferences,
} from './types/workspace';
import {
  computeUpdatedPath,
  detectMediaCategory,
  getFileExtension,
  getMimeType,
  sanitizeArchivePath,
} from './utils/archiveSecurity';
import { measureImageMetrics } from './utils/imageAnalysis';
import { computeTotalSlideshowDuration } from './utils/magicArrange';
import { createSampleCreativeZip } from './utils/sampleArchive';
import {
  DEFAULT_PREFERENCES,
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

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const filesRef = useRef<WorkspaceFile[]>([]);
  filesRef.current = files;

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

  const handleExtractZipFile = useCallback(
    async (file: File) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setSecurityReport(null);

      if (!file.name.toLowerCase().endsWith('.zip') && file.type !== 'application/zip') {
        setErrorMessage(`"${file.name}" does not appear to be a .zip archive.`);
        setActiveSection('workspace');
        return;
      }

      if (file.size > 150 * 1024 * 1024) {
        setStatusMessage(
          `Large archive (${(file.size / (1024 * 1024)).toFixed(1)} MB) — extracting in Web Worker...`
        );
      }

      setActiveSection('workspace');

      try {
        const result = await extractZipArchive(file, (prog) => setProgress(prog));
        setProgress(null);
        setSecurityReport(result.report);

        if (!result.report.valid) {
          result.files.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));
          setErrorMessage(
            result.report.warnings[0]?.message ||
              'Archive failed security validation and was blocked.'
          );
          return;
        }

        // Revoke old URLs before replacing workspace
        filesRef.current.forEach((f) => f.blobUrl && URL.revokeObjectURL(f.blobUrl));

        setFiles(result.files);
        setExplicitFolders(result.folders);
        await Promise.all([
          saveWorkspaceFiles(result.files),
          saveMetaValue('explicitFolders', result.folders),
        ]);

        const totalSize = result.files.reduce((sum, f) => sum + f.size, 0);
        const recentEntry: RecentArchiveRecord = {
          id: `arch-${Date.now()}`,
          archiveName: file.name,
          fileCount: result.files.length,
          totalSize,
          openedAt: Date.now(),
          foldersCount: result.folders.length,
        };
        setRecentArchives((prev) => {
          const next = [
            recentEntry,
            ...prev.filter((r) => r.archiveName !== file.name),
          ].slice(0, 8);
          saveRecentArchives(next);
          return next;
        });

        setStatusMessage(
          `Extracted ${result.files.length} files from "${file.name}" inside your browser.`
        );
      } catch (err) {
        setProgress(null);
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Could not unpack this ZIP file. It may be corrupted or unsupported.'
        );
      }
    },
    []
  );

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
      await handleExtractZipFile(sampleZip);
    } catch (err) {
      setProgress(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load sample archive.'
      );
    }
  }, [handleExtractZipFile]);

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
        data: f.data,
      }))
    );
    triggerBlobDownload(blob, `${studioTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'slideshow'}-originals.zip`);
  }, [files, slides, studioTitle]);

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
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0];
          if (f) handleExtractZipFile(f);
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
          onToggleSidebar={() =>
            updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })
          }
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onNavigate={handleNavigate}
          onUploadTrigger={() => zipInputRef.current?.click()}
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={activeSection}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
            >
              {activeSection === 'dashboard' && (
                <DashboardView
                  files={files}
                  recentArchives={recentArchives}
                  savedSlideshows={savedSlideshows}
                  storageStats={storageStats}
                  onUploadZipFile={handleExtractZipFile}
                  onUploadTrigger={() => zipInputRef.current?.click()}
                  onLoadSample={handleLoadSampleArchive}
                  onOpenWorkspace={() => handleNavigate('workspace')}
                  onOpenStudio={(tplId) => {
                    if (tplId) handleApplyTemplate(tplId);
                    handleNavigate('studio');
                  }}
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
                  securityReport={securityReport}
                  errorMessage={errorMessage}
                  statusMessage={statusMessage}
                  onDismissError={() => setErrorMessage(null)}
                  onDismissStatus={() => setStatusMessage(null)}
                  onUpdatePrefs={updatePrefs}
                  onUploadZipFile={handleExtractZipFile}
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
                  onSendImagesToSlideshow={(imgs) => addWorkspaceImagesToSlideshow(imgs, true)}
                  onUseAudioInSlideshow={handleSelectWorkspaceAudio}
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
