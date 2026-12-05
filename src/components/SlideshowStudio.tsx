import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  BookmarkCheck,
  CalendarClock,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderOpen,
  ImagePlus,
  Layers,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AspectRatio,
  AudioTrack,
  SlideItem,
  SlideshowTemplateId,
  SlideTransition,
  WorkspaceFile,
} from '../types/workspace';
import {
  analyzeAndArrangeSlides,
  computeTotalSlideshowDuration,
  formatDurationClock,
  type MagicArrangeMode,
  type MagicArrangeReport,
} from '../utils/magicArrange';
import { getSlideshowTemplate, SLIDESHOW_TEMPLATES } from '../utils/templates';
import {
  canExportVideoInBrowser,
  exportSlideshowVideo,
  getSupportedVideoFormats,
} from '../utils/videoExporter';
import { triggerBlobDownload } from '../utils/zipClient';
import { DepthParallaxCanvas } from './DepthParallaxCanvas';

interface SlideshowStudioProps {
  projectTitle: string;
  slides: SlideItem[];
  aspectRatio: AspectRatio;
  templateId: SlideshowTemplateId;
  audioTrack: AudioTrack | null;
  musicVolume: number;
  autosavedAt: number | null;
  workspaceImages: WorkspaceFile[];
  workspaceAudioFiles: WorkspaceFile[];
  onHydrateFile?: (
    fileId: string,
    options?: { includeOriginal?: boolean; pinGroup?: string }
  ) => Promise<WorkspaceFile | null>;
  onChangeTitle: (title: string) => void;
  onUpdateSlides: (slides: SlideItem[]) => void;
  onChangeAspectRatio: (ratio: AspectRatio) => void;
  onApplyTemplate: (templateId: SlideshowTemplateId) => void;
  onSetAudioTrack: (track: AudioTrack | null) => void;
  onChangeMusicVolume: (vol: number) => void;
  onSaveProject: () => void;
  onAddWorkspaceImages: (files: WorkspaceFile[]) => void;
  onAddDirectImages: (files: FileList) => void;
  onUploadAudioFile: (file: File) => void;
  onSelectWorkspaceAudio: (file: WorkspaceFile) => void;
  onDownloadOriginalsZip: () => void;
  onRequestClearSlides: () => void;
  onGoToWorkspace: () => void;
}

export function SlideshowStudio({
  projectTitle,
  slides,
  aspectRatio,
  templateId,
  audioTrack,
  musicVolume,
  autosavedAt,
  workspaceImages,
  workspaceAudioFiles,
  onHydrateFile,
  onChangeTitle,
  onUpdateSlides,
  onChangeAspectRatio,
  onApplyTemplate,
  onSetAudioTrack,
  onChangeMusicVolume,
  onSaveProject,
  onAddWorkspaceImages,
  onAddDirectImages,
  onUploadAudioFile,
  onSelectWorkspaceAudio,
  onDownloadOriginalsZip,
  onRequestClearSlides,
  onGoToWorkspace,
}: SlideshowStudioProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Hydrate only the currently displayed slide (and next slide while playing) on demand
  useEffect(() => {
    if (!onHydrateFile || slides.length === 0) return;
    const active = slides[Math.min(activeIndex, slides.length - 1)];
    if (active) {
      void onHydrateFile(active.fileId, { pinGroup: 'studio' });
    }
    if (isPlaying && slides.length > 1) {
      const nextSlide = slides[(activeIndex + 1) % slides.length];
      if (nextSlide) void onHydrateFile(nextSlide.fileId);
    }
  }, [activeIndex, isPlaying, slides, onHydrateFile]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fitMode, setFitMode] = useState<'cover' | 'contain'>('cover');
  const [living3D, setLiving3D] = useState(false);
  const [transitionTriggerKey, setTransitionTriggerKey] = useState(0);
  const [dragSlideIdx, setDragSlideIdx] = useState<number | null>(null);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [exportProgress, setExportProgress] = useState<{
    percent: number;
    label: string;
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState<string | null>(null);
  const [arrangeMode, setArrangeMode] = useState<MagicArrangeMode>('smart');
  const [arrangeMenuOpen, setArrangeMenuOpen] = useState(false);
  const [selectedSlideIds, setSelectedSlideIds] = useState<Set<string>>(() => new Set());
  const [lastArrangeReport, setLastArrangeReport] = useState<MagicArrangeReport | null>(null);
  const [preArrangeSnapshot, setPreArrangeSnapshot] = useState<SlideItem[] | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const directImageInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const arrangeMenuRef = useRef<HTMLDivElement | null>(null);

  const activeTemplate = useMemo(() => getSlideshowTemplate(templateId), [templateId]);
  const supportedFormats = useMemo(() => getSupportedVideoFormats(), []);
  const videoExportSupported = useMemo(() => canExportVideoInBrowser(), []);

  const clampedIndex = Math.min(activeIndex, Math.max(0, slides.length - 1));
  const activeSlide = slides[clampedIndex] ?? null;
  const totalDuration = useMemo(() => computeTotalSlideshowDuration(slides), [slides]);

  // Elapsed time up to current slide
  const elapsedBeforeCurrent = useMemo(
    () => slides.slice(0, clampedIndex).reduce((acc, s) => acc + s.duration, 0),
    [slides, clampedIndex]
  );

  useEffect(() => {
    if (activeIndex >= slides.length && slides.length > 0) {
      setActiveIndex(slides.length - 1);
    }
    if (slides.length === 0) {
      setIsPlaying(false);
      setIsFullscreen(false);
    }
  }, [slides.length, activeIndex]);

  // Playback timer
  useEffect(() => {
    if (!isPlaying || !activeSlide) return;
    const timer = window.setTimeout(() => {
      if (clampedIndex < slides.length - 1) {
        setActiveIndex(clampedIndex + 1);
      } else {
        setActiveIndex(0);
      }
    }, Math.max(500, activeSlide.duration * 1000));

    return () => window.clearTimeout(timer);
  }, [isPlaying, clampedIndex, activeSlide, slides.length]);

  // Synchronize background music playback & volume
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = Math.max(0, Math.min(1, musicVolume));
    if (isPlaying && audioTrack) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [isPlaying, audioTrack, musicVolume]);

  // Keyboard shortcuts when fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === 'ArrowRight') {
        setActiveIndex((i) => (i + 1) % Math.max(1, slides.length));
      } else if (e.key === 'ArrowLeft') {
        setActiveIndex((i) => (i - 1 + slides.length) % Math.max(1, slides.length));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen, slides.length]);

  // Close Magic Arrange menu on outside click or Escape
  useEffect(() => {
    if (!arrangeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (arrangeMenuRef.current && !arrangeMenuRef.current.contains(e.target as Node)) {
        setArrangeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setArrangeMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [arrangeMenuOpen]);

  // Keep selectedSlideIds synced if slides are removed
  useEffect(() => {
    if (selectedSlideIds.size === 0) return;
    const valid = new Set(slides.map((s) => s.id));
    let changed = false;
    const next = new Set<string>();
    selectedSlideIds.forEach((id) => {
      if (valid.has(id)) next.add(id);
      else changed = true;
    });
    if (changed) setSelectedSlideIds(next);
  }, [slides, selectedSlideIds]);

  const toggleSlideSelection = (slideId: string) => {
    setSelectedSlideIds((prev) => {
      const next = new Set(prev);
      if (next.has(slideId)) next.delete(slideId);
      else next.add(slideId);
      return next;
    });
  };

  const handleMagicArrange = (modeOverride?: MagicArrangeMode, reverse = false) => {
    if (slides.length === 0) return;
    const activeMode = modeOverride ?? arrangeMode;
    setArrangeMode(activeMode);
    setArrangeMenuOpen(false);
    setPreArrangeSnapshot(slides.map((s) => ({ ...s })));

    const { slides: arranged, report } = analyzeAndArrangeSlides(slides, aspectRatio, {
      mode: activeMode,
      selectedIds: selectedSlideIds.size >= 2 ? selectedSlideIds : undefined,
      reverse,
    });
    onUpdateSlides(arranged);
    setLastArrangeReport(report);
    setActiveIndex(0);
    setTransitionTriggerKey((k) => k + 1);
    setStudioNotice(report.summary);
  };

  const handleUndoMagicArrange = () => {
    if (!preArrangeSnapshot) return;
    onUpdateSlides(preArrangeSnapshot);
    setPreArrangeSnapshot(null);
    setLastArrangeReport(null);
    setStudioNotice('Restored previous slide order and transitions.');
  };

  const handleMoveSlide = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= slides.length || fromIdx === toIdx) return;
    const copy = [...slides];
    const [item] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, item);
    onUpdateSlides(copy);
    setActiveIndex(toIdx);
  };

  const handleDropSlide = (e: DragEvent<HTMLDivElement>, targetIdx: number) => {
    e.preventDefault();
    if (dragSlideIdx === null || dragSlideIdx === targetIdx) return;
    handleMoveSlide(dragSlideIdx, targetIdx);
    setDragSlideIdx(null);
  };

  const handleUpdateActiveSlide = (patch: Partial<SlideItem>) => {
    if (!activeSlide) return;
    const next = slides.map((s, idx) => (idx === clampedIndex ? { ...s, ...patch } : s));
    onUpdateSlides(next);
  };

  const handleRemoveSlide = (id: string) => {
    const next = slides.filter((s) => s.id !== id);
    onUpdateSlides(next);
  };

  const handleExportVideo = async () => {
    if (slides.length === 0) return;
    setIsPlaying(false);
    setExportError(null);
    setExportProgress({ percent: 2, label: 'Initializing video canvas...' });
    try {
      const result = await exportSlideshowVideo({
        slides,
        aspectRatio,
        audioTrack,
        musicVolume,
        fitMode,
        onProgress: (percent, label) => setExportProgress({ percent, label }),
      });
      const safeTitle = (projectTitle || 'sajvixo-slideshow')
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-');
      triggerBlobDownload(result.blob, `${safeTitle}.${result.extension}`);
      setStudioNotice(`Exported ${result.extension.toUpperCase()} video successfully.`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Video export failed.');
    } finally {
      setExportProgress(null);
    }
  };

  const getTransitionVariants = (transition: SlideTransition) => {
    if (transition === 'zoom') {
      return {
        initial: { opacity: 0, scale: 1.07 },
        animate: { opacity: 1, scale: 1 },
        exit: { opacity: 0, scale: 0.98 },
      };
    }
    if (transition === 'slide') {
      return {
        initial: { opacity: 0, x: 40 },
        animate: { opacity: 1, x: 0 },
        exit: { opacity: 0, x: -40 },
      };
    }
    if (transition === 'dissolve') {
      return {
        initial: { opacity: 0, filter: 'blur(4px)' },
        animate: { opacity: 1, filter: 'blur(0px)' },
        exit: { opacity: 0, filter: 'blur(2px)' },
      };
    }
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
    };
  };

  const getScreenFrameClass = (fullscreenMode: boolean) => {
    if (fullscreenMode) {
      if (aspectRatio === '9:16') {
        return 'h-[min(74vh,calc(88vw*16/9))] aspect-[9/16] shrink-0';
      }
      if (aspectRatio === '1:1') {
        return 'h-[min(74vh,86vw)] aspect-square shrink-0';
      }
      return 'w-[min(88vw,calc(74vh*16/9))] aspect-[16/9] shrink-0';
    }

    if (aspectRatio === '9:16') {
      return 'h-[min(430px,56vh)] sm:h-[468px] max-w-full aspect-[9/16] shrink-0';
    }
    if (aspectRatio === '1:1') {
      return 'h-[min(340px,50vh)] sm:h-[430px] max-w-full aspect-square shrink-0';
    }
    return 'w-full max-w-[780px] aspect-[16/9] shrink-0';
  };

  const frameRingClass =
    activeTemplate.frameStyle === 'matte'
      ? 'ring-4 ring-[#FAF8F4]/90 dark:ring-[#2E2A24] border border-[#D8D0C2] dark:border-[#3A352E]'
      : activeTemplate.frameStyle === 'gold-hairline'
      ? 'ring-1 ring-[#C29B57]/80 border border-[#C29B57]/40'
      : activeTemplate.frameStyle === 'cinematic'
      ? 'border border-white/15 shadow-2xl'
      : 'border border-[#2C2924]';

  const renderStage = (fullscreenMode = false) => {
    if (!activeSlide) return null;
    const variants = getTransitionVariants(activeSlide.transition);

    return (
      <div
        data-testid={fullscreenMode ? 'fullscreen-screen-player' : 'studio-screen-player'}
        data-aspect-ratio={aspectRatio}
        data-fit-mode={fitMode}
        className={`relative overflow-hidden rounded-lg bg-[#0A0908] shadow-xl mx-auto flex items-center justify-center transition-[width,height] duration-200 ${getScreenFrameClass(
          fullscreenMode
        )} ${frameRingClass}`}
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={`${activeSlide.id}-${transitionTriggerKey}`}
            initial={variants.initial}
            animate={variants.animate}
            exit={variants.exit}
            transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
            className="relative h-full w-full overflow-hidden"
          >
            {living3D ? (
              <DepthParallaxCanvas
                src={activeSlide.url}
                alt={activeSlide.name}
                compact
                objectFit={fitMode}
                defaultBreathe
                defaultIntensity={0.95}
                className="h-full w-full"
              />
            ) : (
              <img
                src={activeSlide.url}
                alt={activeSlide.name}
                className={`h-full w-full ${
                  fitMode === 'contain' ? 'object-contain' : 'object-cover'
                }`}
              />
            )}
            {activeTemplate.frameStyle === 'cinematic' && (
              <>
                <div className="pointer-events-none absolute top-0 inset-x-0 h-[4%] bg-black/85" />
                <div className="pointer-events-none absolute bottom-0 inset-x-0 h-[4%] bg-black/85" />
              </>
            )}
            {activeTemplate.showCaptions && activeSlide.caption && (
              <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-5 py-4">
                <p className="font-serif text-lg text-[#FAF8F4]">{activeSlide.caption}</p>
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        {/* Live Slide Playback Progress Line */}
        {isPlaying && (
          <motion.div
            key={`progress-${activeSlide.id}-${clampedIndex}-${activeSlide.duration}`}
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: Math.max(0.5, activeSlide.duration), ease: 'linear' }}
            style={{ transformOrigin: '0% 50%' }}
            className="pointer-events-none absolute bottom-0 inset-x-0 h-[3px] bg-[#C29B57] z-10"
          />
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <input
        ref={directImageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          if (e.target.files && e.target.files.length > 0) {
            onAddDirectImages(e.target.files);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0];
          if (f) onUploadAudioFile(f);
          e.target.value = '';
        }}
      />

      {audioTrack && (
        <audio ref={audioRef} src={audioTrack.url} loop className="hidden" />
      )}

      {/* Top Studio Header */}
      <div className="flex flex-col gap-4 border-b border-[#E5DFD3] dark:border-[#2C2924] pb-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium tracking-[0.16em] uppercase text-[#8C6B32] dark:text-[#C29B57]">
              Creative Slideshow Studio
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={projectTitle}
                onChange={(e) => onChangeTitle(e.target.value)}
                aria-label="Slideshow project title"
                className="font-serif text-2xl sm:text-3xl font-medium bg-transparent border-b border-transparent hover:border-[#D8D0C2] focus:border-[#9E7B3E] text-[#181715] dark:text-[#F4F0E8] focus:outline-none px-0.5"
              />
              {autosavedAt && (
                <span className="text-xs font-mono text-[#6B655D] dark:text-[#A39B8E]">
                  Autosaved {new Date(autosavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => directImageInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Photos
            </button>

            {workspaceImages.length > 0 && (
              <button
                type="button"
                onClick={() => setWorkspacePickerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] whitespace-nowrap shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                From Workspace ({workspaceImages.length})
              </button>
            )}

            {slides.length > 0 && (
              <>
                <div ref={arrangeMenuRef} className="relative inline-flex items-stretch shrink-0">
                  <button
                    type="button"
                    onClick={() => handleMagicArrange()}
                    className="inline-flex items-center gap-1.5 pl-3.5 pr-2.5 py-2 rounded-l-lg bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium hover:opacity-90 transition-opacity whitespace-nowrap"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {selectedSlideIds.size >= 2
                      ? `Magic Arrange (${selectedSlideIds.size})`
                      : 'Magic Arrange'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setArrangeMenuOpen((o) => !o)}
                    aria-label="Choose Magic Arrange strategy"
                    aria-expanded={arrangeMenuOpen}
                    aria-haspopup="menu"
                    className="inline-flex items-center px-2 py-2 rounded-r-lg border-l border-white/25 dark:border-black/20 bg-[#9E7B3E] dark:bg-[#C29B57] text-white dark:text-[#141311] hover:opacity-90 transition-opacity"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>

                  {arrangeMenuOpen && (
                    <div
                      role="menu"
                      aria-label="Magic Arrange options"
                      className="absolute right-0 top-full mt-1.5 z-30 w-64 rounded-xl border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] p-1.5 shadow-xl text-left"
                    >
                      <p className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.12em] text-[#8C6B32] dark:text-[#C29B57]">
                        {selectedSlideIds.size >= 2
                          ? `Arrange ${selectedSlideIds.size} selected slides`
                          : `Arrange all ${slides.length} slides`}
                      </p>
                      {(
                        [
                          {
                            id: 'smart',
                            label: 'Smart Auto',
                            desc: 'Detects capture dates, numbered sets, or visual rhythm',
                            icon: Sparkles,
                          },
                          {
                            id: 'date',
                            label: 'Sort by Date',
                            desc: 'EXIF capture date, filename stamp, or modified time',
                            icon: CalendarClock,
                          },
                          {
                            id: 'name',
                            label: 'Sort by File Name',
                            desc: 'Natural alphanumeric order (IMG_2 before IMG_10)',
                            icon: ArrowDownAZ,
                          },
                          {
                            id: 'rhythm',
                            label: 'Visual Rhythm',
                            desc: 'Best aspect-ratio opener & alternating luminance',
                            icon: Wand2,
                          },
                        ] as const
                      ).map((opt) => {
                        const Icon = opt.icon;
                        const active = arrangeMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="menuitem"
                            onClick={() => handleMagicArrange(opt.id, false)}
                            className={`w-full flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                              active
                                ? 'bg-[#F3EFE6] dark:bg-[#2A2620] text-[#181715] dark:text-[#F4F0E8]'
                                : 'text-[#181715] dark:text-[#F4F0E8] hover:bg-[#FAF8F4] dark:hover:bg-[#26231E]'
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#8C6B32] dark:text-[#C29B57]" />
                            <span className="min-w-0">
                              <span className="block text-xs font-medium">{opt.label}</span>
                              <span className="block text-[10px] leading-snug text-[#6B655D] dark:text-[#A39B8E]">
                                {opt.desc}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                      <div className="my-1 border-t border-[#E5DFD3] dark:border-[#2C2924]" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleMagicArrange(arrangeMode, true)}
                        className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#FAF8F4] dark:hover:bg-[#26231E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                      >
                        <span>Apply in reverse order</span>
                        <span className="font-mono text-[10px]">Z→A</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onSaveProject();
                    setStudioNotice(`Saved "${projectTitle}" to Recent Slideshows.`);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] whitespace-nowrap shrink-0"
                >
                  <BookmarkCheck className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" />
                  Save Project
                </button>

                <button
                  type="button"
                  onClick={onDownloadOriginalsZip}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#1E1C19] text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  Originals ZIP
                </button>

                <button
                  type="button"
                  onClick={handleExportVideo}
                  disabled={!videoExportSupported || exportProgress !== null}
                  title={
                    videoExportSupported
                      ? `Export as ${supportedFormats[0]?.label}`
                      : 'Video recording unavailable in this browser'
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#181715] dark:bg-[#F4F0E8] text-[#FAF8F4] dark:text-[#141311] text-xs font-medium hover:opacity-90 disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  <Film className="h-3.5 w-3.5" />
                  {exportProgress
                    ? `Exporting ${exportProgress.percent}%`
                    : `Export ${supportedFormats[0]?.extension.toUpperCase() || 'Video'}`}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Notices & Export Progress */}
      {studioNotice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-[#F3EFE6] dark:bg-[#23201A] px-4 py-2.5 text-xs text-[#181715] dark:text-[#F4F0E8]">
          <div className="space-y-0.5 min-w-0">
            <p className="font-medium">{studioNotice}</p>
            {lastArrangeReport && lastArrangeReport.arrangedCount > 1 && (
              <p className="text-[11px] font-mono text-[#6B655D] dark:text-[#A39B8E]">
                Opener: {lastArrangeReport.openerName} · Mix:{' '}
                {(['zoom', 'dissolve', 'slide', 'fade'] as SlideTransition[])
                  .filter((t) => lastArrangeReport.transitionCounts[t] > 0)
                  .map((t) => `${t}×${lastArrangeReport.transitionCounts[t]}`)
                  .join(' · ')}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {preArrangeSnapshot && (
              <button
                type="button"
                onClick={handleUndoMagicArrange}
                className="inline-flex items-center gap-1 rounded-md border border-[#C8BEA9] dark:border-[#423D35] bg-white/80 dark:bg-[#1B1916] px-2.5 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]"
              >
                <RotateCcw className="h-3 w-3" />
                Undo Arrange
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setStudioNotice(null);
                setLastArrangeReport(null);
              }}
              className="text-[#8C6B32] dark:text-[#C29B57] font-medium hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {exportError && (
        <div className="flex items-center justify-between rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-800 dark:text-red-300">
          <span>{exportError}</span>
          <button type="button" onClick={() => setExportError(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {exportProgress && (
        <div className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#181715] dark:text-[#F4F0E8]">
              {exportProgress.label}
            </span>
            <span className="font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
              {exportProgress.percent}%
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
            <div
              className="h-full bg-[#9E7B3E] dark:bg-[#C29B57] transition-all"
              style={{ width: `${exportProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Empty Studio State */}
      {slides.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#1B1916] px-6 py-16 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F3EFE6] dark:bg-[#26221C] text-[#8C6B32] dark:text-[#C29B57]">
            <ImagePlus className="h-7 w-7" aria-hidden="true" />
          </div>
          <h2 className="mt-4 font-serif text-3xl font-medium text-[#181715] dark:text-[#F4F0E8]">
            Compose your slideshow sequence
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-[#6B655D] dark:text-[#A39B8E]">
            Add photographs directly from your device or pull extracted images from your ZIP
            Workspace to arrange transitions, music, and templates.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => directImageInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-sm font-medium hover:opacity-90"
            >
              <Upload className="h-4 w-4" />
              Select Images
            </button>
            {workspaceImages.length > 0 ? (
              <button
                type="button"
                onClick={() => onAddWorkspaceImages(workspaceImages)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] text-sm font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#2C2822]"
              >
                Import All {workspaceImages.length} Workspace Photos
              </button>
            ) : (
              <button
                type="button"
                onClick={onGoToWorkspace}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] text-sm font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Go to ZIP Workspace
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left/Center: Stage + Timeline */}
          <div className="xl:col-span-8 space-y-5">
            {/* Stage Canvas */}
            <div className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/70 dark:bg-[#1B1916] p-4 sm:p-5 space-y-4">
              {/* Screen Player Top Bar: Aspect Switcher & Framing */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5" role="group" aria-label="Screen aspect ratio">
                  {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ratio) => (
                    <button
                      key={`stage-ratio-${ratio}`}
                      type="button"
                      onClick={() => onChangeAspectRatio(ratio)}
                      className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-medium transition-colors ${
                        aspectRatio === ratio
                          ? 'bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311]'
                          : 'bg-white dark:bg-[#23201B] border border-[#E5DFD3] dark:border-[#34302A] text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
                      }`}
                    >
                      {ratio === '16:9' ? '16:9 Wide' : ratio === '9:16' ? '9:16 Vertical' : '1:1 Square'}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={living3D}
                    onClick={() => setLiving3D((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      living3D
                        ? 'border-[#8C6B32] bg-[#8C6B32] text-[#FAF8F4]'
                        : 'border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    Living 3D
                  </button>

                  <div className="flex items-center gap-1 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setFitMode('cover')}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                        fitMode === 'cover'
                          ? 'bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311]'
                          : 'text-[#6B655D] dark:text-[#A39B8E]'
                      }`}
                    >
                      Fill
                    </button>
                    <button
                      type="button"
                      onClick={() => setFitMode('contain')}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                        fitMode === 'contain'
                          ? 'bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311]'
                          : 'text-[#6B655D] dark:text-[#A39B8E]'
                      }`}
                    >
                      Fit
                    </button>
                  </div>
                </div>
              </div>

              {/* Stable Theatre Viewport */}
              <div className="min-h-[240px] sm:min-h-[490px] rounded-xl bg-[#12110F] border border-[#2C2924] p-3 sm:p-5 flex items-center justify-center overflow-hidden">
                {renderStage(false)}
              </div>

              {/* Transport Controls */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setActiveIndex((i) => (i - 1 + slides.length) % slides.length)
                    }
                    aria-label="Previous slide"
                    className="rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] p-2 text-[#181715] dark:text-[#F4F0E8] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2A23]"
                  >
                    <SkipBack className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsPlaying((p) => !p)}
                    aria-label={isPlaying ? 'Pause slideshow' : 'Play slideshow'}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-4 py-2 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90"
                  >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {isPlaying ? 'Pause' : 'Play'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveIndex((i) => (i + 1) % slides.length)}
                    aria-label="Next slide"
                    className="rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] p-2 text-[#181715] dark:text-[#F4F0E8] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2A23]"
                  >
                    <SkipForward className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                  <span>
                    Slide {clampedIndex + 1}/{slides.length}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {formatDurationClock(elapsedBeforeCurrent)} /{' '}
                    {formatDurationClock(totalDuration)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setIsFullscreen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-white dark:bg-[#23201B] px-3 py-2 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2A23]"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  Fullscreen
                </button>
              </div>
            </div>

            {/* Professional Timeline + Thumbnail Strip */}
            <div className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                    Timeline & Slide Sequence
                  </h2>
                  <p className="text-[11px] text-[#6B655D] dark:text-[#A39B8E]">
                    Drag slides to reorder, or check 2+ slides to run Magic Arrange on that subset.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {selectedSlideIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedSlideIds(new Set())}
                      className="text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
                    >
                      Clear selection ({selectedSlideIds.size})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onRequestClearSlides}
                    className="text-xs font-medium text-red-700 dark:text-red-400 hover:underline"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              {/* Proportional Visual Timeline Track */}
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620] p-0.5 gap-0.5">
                {slides.map((s, idx) => (
                  <button
                    key={`track-${s.id}`}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    title={`${s.name} (${s.duration}s)`}
                    style={{ flexGrow: Math.max(1, s.duration) }}
                    className={`h-full rounded-full transition-colors ${
                      idx === clampedIndex
                        ? 'bg-[#9E7B3E] dark:bg-[#C29B57]'
                        : 'bg-[#CFC5B4] dark:bg-[#4B453C] hover:bg-[#B2A691]'
                    }`}
                  />
                ))}
              </div>

              {/* Thumbnail Strip */}
              <div className="flex gap-3 overflow-x-auto pb-2">
                {slides.map((slide, idx) => {
                  const isActive = idx === clampedIndex;
                  const isChecked = selectedSlideIds.has(slide.id);
                  return (
                    <div
                      key={slide.id}
                      draggable
                      onDragStart={() => setDragSlideIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => handleDropSlide(e, idx)}
                      className={`w-36 shrink-0 rounded-xl border p-2 transition-colors cursor-grab active:cursor-grabbing ${
                        isActive
                          ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F7F3EB] dark:bg-[#26221B]'
                          : isChecked
                          ? 'border-[#9E7B3E]/60 dark:border-[#C29B57]/60 bg-[#FAF6ED] dark:bg-[#201D18]'
                          : 'border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4] dark:bg-[#161412]'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => toggleSlideSelection(slide.id)}
                          aria-label={isChecked ? `Deselect slide ${slide.name}` : `Select slide ${slide.name}`}
                          className="p-0.5 text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                        >
                          {isChecked ? (
                            <CheckSquare className="h-3.5 w-3.5 text-[#9E7B3E] dark:text-[#C29B57]" />
                          ) : (
                            <Square className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <span className="font-mono text-[10px] tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                          #{idx + 1}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveIndex(idx)}
                        className="w-full text-left"
                      >
                        <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-[#E5DFD3] dark:bg-[#25221D]">
                          <img
                            src={slide.thumbnailUrl || slide.url}
                            alt={slide.name}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <p className="mt-1.5 truncate text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]">
                          {slide.name}
                        </p>
                        <p className="text-[10px] font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                          {slide.duration}s · {slide.transition}
                        </p>
                      </button>

                      <div className="mt-1.5 flex items-center justify-between border-t border-[#E5DFD3] dark:border-[#2C2924] pt-1">
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => handleMoveSlide(idx, idx - 1)}
                            disabled={idx === 0}
                            aria-label={`Move slide ${idx + 1} left`}
                            className="p-1 rounded text-[#6B655D] dark:text-[#A39B8E] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
                          >
                            <ArrowLeft className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveSlide(idx, idx + 1)}
                            disabled={idx === slides.length - 1}
                            aria-label={`Move slide ${idx + 1} right`}
                            className="p-1 rounded text-[#6B655D] dark:text-[#A39B8E] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
                          >
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveSlide(slide.id)}
                          aria-label={`Remove slide ${slide.name}`}
                          className="p-1 rounded text-[#6B655D] dark:text-[#A39B8E] hover:text-red-700 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Inspector: Templates, Slide Settings, Aspect Ratio, Audio & Export Info */}
          <div className="xl:col-span-4 space-y-5">
            {/* Creative Templates */}
            <section className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8] shrink-0">
                  Creative Templates
                </h2>
                <span className="truncate text-[11px] font-mono text-[#8C6B32] dark:text-[#C29B57]">
                  {activeTemplate.name}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {SLIDESHOW_TEMPLATES.map((tpl) => {
                  const selected = tpl.id === templateId;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        onApplyTemplate(tpl.id);
                        setTransitionTriggerKey((k) => k + 1);
                      }}
                      className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                        selected
                          ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#26221B]'
                          : 'border-[#E5DFD3] dark:border-[#2C2924] hover:border-[#C8BEA9]'
                      }`}
                    >
                      <p className="text-xs font-medium text-[#181715] dark:text-[#F4F0E8] truncate">
                        {tpl.name}
                      </p>
                      <p className="mt-0.5 text-[10px] font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E]">
                        {tpl.aspectRatio} · {tpl.defaultDuration}s
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Aspect Ratio & Active Slide Settings */}
            <section className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-4 space-y-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#6B655D] dark:text-[#A39B8E]">
                  Aspect Ratio
                </p>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => onChangeAspectRatio(ratio)}
                      className={`py-2 rounded-lg border text-xs font-mono tabular-nums font-medium transition-colors ${
                        aspectRatio === ratio
                          ? 'border-[#181715] dark:border-[#C29B57] bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311]'
                          : 'border-[#E5DFD3] dark:border-[#34302A] text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F]'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>

              {activeSlide && (
                <div className="border-t border-[#E5DFD3] dark:border-[#2C2924] pt-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#6B655D] dark:text-[#A39B8E]">
                      Selected Slide #{clampedIndex + 1}
                    </p>
                    <button
                      type="button"
                      onClick={() => setTransitionTriggerKey((k) => k + 1)}
                      className="text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
                    >
                      Preview Transition
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="slide-duration" className="text-[#181715] dark:text-[#F4F0E8]">
                        Duration
                      </label>
                      <span className="font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
                        {activeSlide.duration}s
                      </span>
                    </div>
                    <input
                      id="slide-duration"
                      type="range"
                      min={1}
                      max={15}
                      step={0.5}
                      value={activeSlide.duration}
                      onChange={(e) =>
                        handleUpdateActiveSlide({ duration: Number(e.target.value) })
                      }
                      className="mt-1.5 w-full accent-[#9E7B3E]"
                    />
                  </div>

                  <div>
                    <p className="text-xs text-[#181715] dark:text-[#F4F0E8] mb-1.5">Transition</p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(['fade', 'zoom', 'dissolve', 'slide'] as SlideTransition[]).map((tr) => (
                        <button
                          key={tr}
                          type="button"
                          onClick={() => {
                            handleUpdateActiveSlide({ transition: tr });
                            setTransitionTriggerKey((k) => k + 1);
                          }}
                          className={`py-1.5 rounded-lg border text-xs capitalize transition-colors ${
                            activeSlide.transition === tr
                              ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#26221B] font-medium text-[#181715] dark:text-[#F4F0E8]'
                              : 'border-[#E5DFD3] dark:border-[#34302A] text-[#6B655D] dark:text-[#A39B8E]'
                          }`}
                        >
                          {tr}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="slide-caption"
                      className="block text-xs text-[#181715] dark:text-[#F4F0E8]"
                    >
                      Caption (optional)
                    </label>
                    <input
                      id="slide-caption"
                      type="text"
                      value={activeSlide.caption ?? ''}
                      onChange={(e) => handleUpdateActiveSlide({ caption: e.target.value })}
                      placeholder="Add editorial caption..."
                      className="mt-1 w-full rounded-lg border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#141311] px-2.5 py-1.5 text-xs text-[#181715] dark:text-[#F4F0E8]"
                    />
                  </div>
                </div>
              )}
            </section>

            {/* Background Music & Volume */}
            <section className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8] flex items-center gap-2">
                  <Music className="h-4 w-4 text-[#8C6B32] dark:text-[#C29B57]" />
                  Background Audio
                </h2>
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="text-xs font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
                >
                  Upload Audio
                </button>
              </div>

              {audioTrack ? (
                <div className="space-y-3 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4] dark:bg-[#141311] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-[#181715] dark:text-[#F4F0E8]">
                      {audioTrack.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSetAudioTrack(null)}
                      aria-label="Remove background audio"
                      className="text-xs text-red-700 dark:text-red-400 hover:underline shrink-0"
                    >
                      Remove
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs text-[#6B655D] dark:text-[#A39B8E]">
                      <span className="inline-flex items-center gap-1.5">
                        {musicVolume === 0 ? (
                          <VolumeX className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" />
                        )}
                        Music Volume
                      </span>
                      <span className="font-mono tabular-nums">
                        {Math.round(musicVolume * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={musicVolume}
                      aria-label="Music volume"
                      onChange={(e) => onChangeMusicVolume(Number(e.target.value))}
                      className="mt-1.5 w-full accent-[#9E7B3E]"
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#6B655D] dark:text-[#A39B8E]">
                  Attach an MP3, WAV, or OGG soundtrack to play alongside your slideshow.
                </p>
              )}

              {workspaceAudioFiles.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E]">
                    Available from unpacked ZIP:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {workspaceAudioFiles.map((af) => (
                      <button
                        key={af.id}
                        type="button"
                        onClick={() => onSelectWorkspaceAudio(af)}
                        className="px-2.5 py-1 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-[11px] text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] truncate max-w-full"
                      >
                        Use {af.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Browser Export Capabilities Notice */}
            <section className="rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F7F3EB] dark:bg-[#181613] p-4 text-xs text-[#6B655D] dark:text-[#A39B8E] space-y-1.5">
              <p className="font-medium text-[#181715] dark:text-[#F4F0E8]">
                Browser Video Export Capabilities
              </p>
              {videoExportSupported ? (
                <p>
                  Supported formats in this browser:{' '}
                  <span className="font-mono text-[#181715] dark:text-[#F4F0E8]">
                    {supportedFormats.map((f) => f.label).join(', ')}
                  </span>
                  . Video renders directly on your device.
                </p>
              ) : (
                <p>
                  MediaRecorder canvas export is unavailable in this browser. You can present in
                  Fullscreen mode or download your original high-res images as a ZIP.
                </p>
              )}
            </section>
          </div>
        </div>
      )}

      {/* Workspace Image Picker Modal */}
      {workspacePickerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add images from workspace"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#1E1C19] p-5 shadow-xl max-h-[82vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-[#E5DFD3] dark:border-[#2C2924]">
              <h3 className="font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                Workspace Photos ({workspaceImages.length})
              </h3>
              <button
                type="button"
                onClick={() => setWorkspacePickerOpen(false)}
                aria-label="Close workspace photo picker"
                className="p-1.5 rounded-lg text-[#6B655D] dark:text-[#A39B8E]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex-1 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-3">
              {workspaceImages.map((img) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => {
                    onAddWorkspaceImages([img]);
                    setStudioNotice(`Added "${img.name}" to slideshow.`);
                  }}
                  className="group rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#161412] p-2 text-left hover:border-[#9E7B3E]"
                >
                  <div className="aspect-[4/3] overflow-hidden rounded-lg bg-[#EFE9DD] dark:bg-[#24211D]">
                    {(img.thumbnailUrl || img.blobUrl) && (
                      <img
                        src={img.thumbnailUrl || img.blobUrl}
                        alt={img.name}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover group-hover:scale-[1.03] transition-transform"
                      />
                    )}
                  </div>
                  <p className="mt-1.5 truncate text-xs font-medium text-[#181715] dark:text-[#F4F0E8]">
                    {img.name}
                  </p>
                </button>
              ))}
            </div>

            <div className="mt-4 pt-3 border-t border-[#E5DFD3] dark:border-[#2C2924] flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  onAddWorkspaceImages(workspaceImages);
                  setWorkspacePickerOpen(false);
                }}
                className="px-4 py-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-white dark:text-[#141311] text-xs font-medium"
              >
                Add All {workspaceImages.length} Photos
              </button>
              <button
                type="button"
                onClick={() => setWorkspacePickerOpen(false)}
                className="px-4 py-2 rounded-lg border border-[#E5DFD3] dark:border-[#34302A] text-xs font-medium"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Slideshow Lightbox */}
      {isFullscreen && activeSlide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Fullscreen slideshow preview"
          className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#0E0D0C] p-6 text-[#FAF8F4]"
        >
          <div className="flex w-full max-w-[1320px] items-center justify-between">
            <div>
              <p className="font-serif text-xl font-medium">{projectTitle}</p>
              <p className="text-xs font-mono text-[#A39B8E] tabular-nums">
                {clampedIndex + 1} / {slides.length} · {activeSlide.name}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsFullscreen(false)}
              aria-label="Exit fullscreen"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-medium hover:bg-white/20"
            >
              <Minimize2 className="h-4 w-4" />
              Exit Fullscreen
            </button>
          </div>

          <div className="my-auto flex w-full items-center justify-center gap-4">
            <button
              type="button"
              onClick={() =>
                setActiveIndex((i) => (i - 1 + slides.length) % slides.length)
              }
              aria-label="Previous slide in fullscreen"
              className="hidden sm:flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-white/10 hover:bg-white/20"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            {renderStage(true)}
            <button
              type="button"
              onClick={() => setActiveIndex((i) => (i + 1) % slides.length)}
              aria-label="Next slide in fullscreen"
              className="hidden sm:flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-white/10 hover:bg-white/20"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 rounded-lg border border-white/20 bg-white/10 p-1">
              {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ratio) => (
                <button
                  key={`fs-ratio-${ratio}`}
                  type="button"
                  onClick={() => onChangeAspectRatio(ratio)}
                  className={`px-2.5 py-1 rounded text-xs font-mono ${
                    aspectRatio === ratio
                      ? 'bg-[#C29B57] text-[#141311] font-medium'
                      : 'text-[#FAF8F4]/80 hover:text-white'
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setIsPlaying((p) => !p)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#C29B57] px-5 py-2.5 text-xs font-medium text-[#141311]"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
