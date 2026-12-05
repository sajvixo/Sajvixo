import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Film,
  Grid2x2,
  Layers,
  Loader2,
  Maximize2,
  PenLine,
  Play,
  RotateCcw,
  RotateCw,
  Route,
  Shuffle,
  Sparkles,
  Square,
  Trash2,
  Video,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { WorkspaceFile } from '../types/workspace';
import {
  BASE_PRINT_WIDTH,
  BOARD_HEIGHT,
  BOARD_WIDTH,
  buildCurvedPathSvg,
  computeCameraPoseAtProgress,
  computeLightTableLayout,
  exportLightTableFlythroughVideo,
  type LightTableCard,
  type LightTableLayoutPreset,
} from '../utils/lightTable';

const STORAGE_KEY = 'sajvixo:light-table:v1';

interface SavedBoardState {
  cards: Record<string, LightTableCard>;
  pathIds: string[];
}

interface LightTableViewProps {
  files: WorkspaceFile[];
  onOpenLightbox: (file: WorkspaceFile, openIn3D?: boolean) => void;
  onSendToSlideshow: (files: WorkspaceFile[]) => void;
}

function loadSavedState(): SavedBoardState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { cards: {}, pathIds: [] };
    const parsed = JSON.parse(raw) as Partial<SavedBoardState>;
    return {
      cards: parsed.cards && typeof parsed.cards === 'object' ? parsed.cards : {},
      pathIds: Array.isArray(parsed.pathIds) ? parsed.pathIds.filter((x) => typeof x === 'string') : [],
    };
  } catch {
    return { cards: {}, pathIds: [] };
  }
}

export function LightTableView({
  files,
  onOpenLightbox,
  onSendToSlideshow,
}: LightTableViewProps) {
  const imageFiles = useMemo(
    () => files.filter((f) => f.category === 'image' && Boolean(f.thumbnailUrl || f.blobUrl)),
    [files]
  );

  const filesById = useMemo(() => new Map(imageFiles.map((f) => [f.id, f])), [imageFiles]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [cards, setCards] = useState<LightTableCard[]>([]);
  const [pathIds, setPathIds] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [connectMode, setConnectMode] = useState(false);

  // Interactive viewport zoom/pan when browsing the table manually
  const [viewZoom, setViewZoom] = useState(0.66);
  const [viewPan, setViewPan] = useState({ x: 0, y: 0 });
  const [stageSize, setStageSize] = useState({ w: 960, h: 580 });

  // Documentary flythrough playback
  const [isPlaying, setIsPlaying] = useState(false);
  const [playProgress, setPlayProgress] = useState(0);

  // Video export state
  const [exporting, setExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  // Drag refs (no unnecessary re-renders during drag)
  const dragRef = useRef<{
    type: 'card' | 'pan';
    cardId?: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  // Measure stage container so fit-all zoom matches any screen width
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ w: rect.width, h: rect.height });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitBoardZoom = useMemo(() => {
    const zw = (stageSize.w - 32) / BOARD_WIDTH;
    const zh = (stageSize.h - 32) / BOARD_HEIGHT;
    return Math.max(0.32, Math.min(0.95, Math.min(zw, zh)));
  }, [stageSize]);

  // Fit zoom nicely on first mount
  const initializedZoomRef = useRef(false);
  useEffect(() => {
    if (!initializedZoomRef.current && stageSize.w > 200) {
      initializedZoomRef.current = true;
      setViewZoom(fitBoardZoom);
      setViewPan({ x: 0, y: 0 });
    }
  }, [fitBoardZoom, stageSize.w]);

  // Synchronize cards with current imageFiles while restoring persisted placements/notes
  useEffect(() => {
    const ids = imageFiles.map((f) => f.id);
    const idSet = new Set(ids);
    const saved = loadSavedState();

    setCards((prev) => {
      const prevMap = new Map(prev.map((c) => [c.fileId, c]));
      const defaults = new Map(
        computeLightTableLayout(ids, 'scatter').map((c) => [c.fileId, c])
      );
      let maxZ = 0;
      const merged: LightTableCard[] = ids.map((id, idx) => {
        const existing = prevMap.get(id) ?? saved.cards[id];
        if (existing) {
          maxZ = Math.max(maxZ, existing.zIndex);
          return existing;
        }
        const def = defaults.get(id)!;
        return { ...def, zIndex: maxZ + idx + 1 };
      });
      return merged;
    });

    setPathIds((prev) => {
      const source = prev.length > 0 ? prev : saved.pathIds;
      return source.filter((id) => idSet.has(id));
    });
  }, [imageFiles]);

  // Persist changes locally
  useEffect(() => {
    if (cards.length === 0) return;
    const saved = loadSavedState();
    for (const c of cards) {
      saved.cards[c.fileId] = c;
    }
    saved.pathIds = pathIds;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // Ignore quota errors on localStorage
    }
  }, [cards, pathIds]);

  const cardsById = useMemo(() => new Map(cards.map((c) => [c.fileId, c])), [cards]);

  const selectedCard = selectedId ? cardsById.get(selectedId) ?? null : null;
  const selectedFile = selectedId ? filesById.get(selectedId) ?? null : null;

  const activePose = useMemo(
    () => (isPlaying ? computeCameraPoseAtProgress(pathIds, cardsById, playProgress) : null),
    [isPlaying, pathIds, cardsById, playProgress]
  );

  // Documentary flythrough playback loop
  useEffect(() => {
    if (!isPlaying) return;
    if (pathIds.length === 0) {
      setIsPlaying(false);
      return;
    }
    const durationMs = Math.max(3000, pathIds.length * 2600);
    const startWall = performance.now() - playProgress * durationMs;
    let rafId = 0;

    const tick = (now: number) => {
      const next = (now - startWall) / durationMs;
      if (next >= 1) {
        setPlayProgress(1);
        setIsPlaying(false);
        return;
      }
      setPlayProgress(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, pathIds.length]);

  const applyPreset = (preset: LightTableLayoutPreset) => {
    setIsPlaying(false);
    const notes: Record<string, string> = {};
    for (const c of cards) notes[c.fileId] = c.note;
    const next = computeLightTableLayout(
      imageFiles.map((f) => f.id),
      preset,
      notes
    );
    setCards(next);
    setViewZoom(fitBoardZoom);
    setViewPan({ x: 0, y: 0 });
    setNotice(
      preset === 'scatter'
        ? 'Arranged prints in an editorial scatter.'
        : preset === 'proof'
        ? 'Aligned prints into a crisp proof sheet.'
        : 'Gathered prints into a loose tactile stack.'
    );
  };

  const handleAutoPath = () => {
    if (cards.length === 0) return;
    // Left-to-right reading sweep across rows for a natural documentary walkthrough
    const ordered = [...cards]
      .sort((a, b) => {
        const rowA = Math.round(a.y / 260);
        const rowB = Math.round(b.y / 260);
        if (rowA !== rowB) return rowA - rowB;
        return a.x - b.x;
      })
      .map((c) => c.fileId);
    setPathIds(ordered);
    setNotice(`Auto-threaded ${ordered.length} camera stops across the table.`);
  };

  const toggleStopInPath = (fileId: string) => {
    setPathIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]
    );
  };

  const bringToFront = (fileId: string) => {
    setCards((prev) => {
      const maxZ = prev.reduce((m, c) => Math.max(m, c.zIndex), 0);
      return prev.map((c) => (c.fileId === fileId ? { ...c, zIndex: maxZ + 1 } : c));
    });
  };

  const updateCard = (fileId: string, patch: Partial<LightTableCard>) => {
    setCards((prev) => prev.map((c) => (c.fileId === fileId ? { ...c, ...patch } : c)));
  };

  const handleCardPointerDown = (e: React.PointerEvent, card: LightTableCard) => {
    if (isPlaying) return;
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    bringToFront(card.fileId);
    setSelectedId(card.fileId);
    dragRef.current = {
      type: 'card',
      cardId: card.fileId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: card.x,
      origY: card.y,
      moved: false,
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (isPlaying) return;
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.boardBg) return;
    setSelectedId(null);
    setEditingNoteId(null);
    dragRef.current = {
      type: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: viewPan.x,
      origY: viewPan.y,
      moved: false,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;

    if (drag.type === 'card' && drag.cardId) {
      const nx = Math.max(90, Math.min(BOARD_WIDTH - 90, drag.origX + dx / viewZoom));
      const ny = Math.max(90, Math.min(BOARD_HEIGHT - 90, drag.origY + dy / viewZoom));
      updateCard(drag.cardId, { x: Math.round(nx), y: Math.round(ny) });
    } else if (drag.type === 'pan') {
      setViewPan({ x: drag.origX + dx, y: drag.origY + dy });
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.type === 'card' && drag.cardId && !drag.moved && connectMode) {
      e.stopPropagation();
      toggleStopInPath(drag.cardId);
    }
  };

  const handleStartFlythrough = () => {
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    let activePath = pathIds;
    if (activePath.length === 0) {
      activePath = [...cards]
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map((c) => c.fileId);
      setPathIds(activePath);
    }
    if (activePath.length === 0) return;
    setSelectedId(null);
    setEditingNoteId(null);
    setConnectMode(false);
    setPlayProgress(0);
    setIsPlaying(true);
  };

  const handleExportVideo = async () => {
    if (exporting) {
      exportAbortRef.current?.abort();
      return;
    }
    const targetPath =
      pathIds.length > 0
        ? pathIds
        : [...cards].sort((a, b) => a.y - b.y || a.x - b.x).map((c) => c.fileId);
    if (targetPath.length === 0) return;
    if (pathIds.length === 0) setPathIds(targetPath);

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setExportPct(0);
    setNotice('Rendering documentary light-table flythrough video...');

    try {
      const darkTheme = document.documentElement.classList.contains('dark');
      const imageUrlsById = new Map<string, string>();
      const namesById = new Map<string, string>();
      for (const f of imageFiles) {
        const src = f.blobUrl || f.thumbnailUrl;
        if (src) imageUrlsById.set(f.id, src);
        namesById.set(f.id, f.name);
      }

      const blob = await exportLightTableFlythroughVideo({
        cards,
        pathIds: targetPath,
        imageUrlsById,
        namesById,
        darkTheme,
        onProgress: setExportPct,
        signal: controller.signal,
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sajvixo-light-table-${targetPath.length}stops.webm`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setNotice(`Exported flythrough video (${targetPath.length} stops).`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Flythrough export stopped.');
    } finally {
      setExporting(false);
      setExportPct(0);
      exportAbortRef.current = null;
    }
  };

  const handleSendPathToStudio = () => {
    const orderedIds = pathIds.length > 0 ? pathIds : cards.map((c) => c.fileId);
    const orderedFiles = orderedIds
      .map((id) => filesById.get(id))
      .filter((f): f is WorkspaceFile => Boolean(f));
    if (orderedFiles.length > 0) {
      onSendToSlideshow(orderedFiles);
    }
  };

  const curvedPathD = useMemo(
    () => buildCurvedPathSvg(pathIds, cardsById),
    [pathIds, cardsById]
  );

  // Compute CSS transform for the logical 1600x1040 board inside stageSize
  const boardTransform = useMemo(() => {
    if (activePose) {
      const scaleToStage = Math.min(stageSize.w / 720, stageSize.h / 460);
      const z = activePose.zoom * scaleToStage * 0.68;
      return `translate(${stageSize.w / 2}px, ${stageSize.h / 2}px) rotate(${activePose.rotation.toFixed(2)}deg) scale(${z.toFixed(4)}) translate(${-activePose.centerX}px, ${-activePose.centerY}px)`;
    }
    return `translate(${stageSize.w / 2 + viewPan.x}px, ${stageSize.h / 2 + viewPan.y}px) scale(${viewZoom.toFixed(4)}) translate(${-BOARD_WIDTH / 2}px, ${-BOARD_HEIGHT / 2}px)`;
  }, [activePose, stageSize, viewPan, viewZoom]);

  const activeCaption = useMemo(() => {
    if (!activePose) return null;
    const stopId = pathIds[activePose.activeStopIndex];
    if (!stopId) return null;
    const card = cardsById.get(stopId);
    const file = filesById.get(stopId);
    const text =
      card?.note ||
      (file?.name ?? '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    return {
      index: activePose.activeStopIndex + 1,
      total: pathIds.length,
      text,
    };
  }, [activePose, pathIds, cardsById, filesById]);

  if (imageFiles.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[#D8D0C2] dark:border-[#34302A] bg-[#F5F1E8]/70 dark:bg-[#191714] px-6 py-16 text-center">
        <Layers className="mx-auto h-8 w-8 text-[#8C6B32] dark:text-[#C29B57]" />
        <p className="mt-3 font-serif text-xl text-[#181715] dark:text-[#F4F0E8]">
          No photographs in this view yet
        </p>
        <p className="mt-1 text-xs text-[#6B655D] dark:text-[#A39B8E]">
          Switch to All Files or a folder with images to spread prints onto the Light Table.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="light-table-view" className="space-y-3">
      {/* Compact Editorial Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4] dark:bg-[#1B1916] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => applyPreset('scatter')}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-2 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]"
          >
            <Shuffle className="h-3 w-3 text-[#8C6B32] dark:text-[#C29B57]" />
            Scatter
          </button>
          <button
            type="button"
            onClick={() => applyPreset('proof')}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-2 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]"
          >
            <Grid2x2 className="h-3 w-3 text-[#8C6B32] dark:text-[#C29B57]" />
            Proof Sheet
          </button>
          <button
            type="button"
            onClick={() => applyPreset('pile')}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-2 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]"
          >
            <Layers className="h-3 w-3 text-[#8C6B32] dark:text-[#C29B57]" />
            Stack
          </button>

          <span className="mx-0.5 h-4 w-px bg-[#E5DFD3] dark:bg-[#34302A]" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setConnectMode((m) => !m)}
            aria-pressed={connectMode}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
              connectMode
                ? 'border-[#8C6B32] bg-[#8C6B32] text-[#FAF8F4]'
                : 'border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]'
            }`}
          >
            <Route className="h-3 w-3" />
            {connectMode ? 'Clicking Stops…' : `Edit Path (${pathIds.length})`}
          </button>

          <button
            type="button"
            onClick={handleAutoPath}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-2 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]"
          >
            <Sparkles className="h-3 w-3 text-[#8C6B32] dark:text-[#C29B57]" />
            Auto Path
          </button>

          {pathIds.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                setPathIds([]);
              }}
              aria-label="Clear camera path"
              className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] text-[#6B655D] dark:text-[#A39B8E] hover:text-[#991B1B]"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={handleStartFlythrough}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-opacity ${
              isPlaying
                ? 'bg-[#9E7B3E] text-white'
                : 'bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311]'
            }`}
          >
            {isPlaying ? <Square className="h-2.5 w-2.5 fill-current" /> : <Play className="h-3 w-3" />}
            {isPlaying ? 'Stop Flythrough' : 'Play Flythrough'}
          </button>

          <button
            type="button"
            onClick={() => void handleExportVideo()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#8C6B32]/50 bg-[#F3EFE6] dark:bg-[#26221C] px-2 py-1 text-[11px] font-medium text-[#5E451B] dark:text-[#E3C184] hover:border-[#8C6B32]"
          >
            {exporting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Video className="h-3 w-3" />
            )}
            {exporting ? `Exporting ${exportPct}%` : 'Export Video'}
          </button>

          <button
            type="button"
            onClick={handleSendPathToStudio}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-2 py-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E]"
          >
            <Film className="h-3 w-3 text-[#8C6B32] dark:text-[#C29B57]" />
            To Studio
          </button>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/70 dark:bg-[#1E1C18] px-3 py-1.5 text-xs text-[#4F4A43] dark:text-[#D5CEC2]">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[11px] font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Selected Print Micro-Inspector */}
      {selectedCard && selectedFile && !isPlaying && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#D9C8A6] dark:border-[#4A3D26] bg-[#FCF9F2] dark:bg-[#1E1B16] px-3 py-1.5 text-xs">
          <span className="font-medium text-[#181715] dark:text-[#F4F0E8] truncate max-w-[240px]">
            {selectedFile.name}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                updateCard(selectedCard.fileId, {
                  rotation: Number((selectedCard.rotation - 6).toFixed(1)),
                })
              }
              title="Tilt left"
              className="rounded border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#25221D] p-1 hover:border-[#9E7B3E]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                updateCard(selectedCard.fileId, {
                  rotation: Number((selectedCard.rotation + 6).toFixed(1)),
                })
              }
              title="Tilt right"
              className="rounded border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#25221D] p-1 hover:border-[#9E7B3E]"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                updateCard(selectedCard.fileId, {
                  scale: Number(Math.max(0.75, selectedCard.scale - 0.12).toFixed(2)),
                })
              }
              title="Smaller print"
              className="rounded border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#25221D] px-1.5 py-0.5 font-mono text-[11px]"
            >
              −
            </button>
            <button
              type="button"
              onClick={() =>
                updateCard(selectedCard.fileId, {
                  scale: Number(Math.min(1.45, selectedCard.scale + 0.12).toFixed(2)),
                })
              }
              title="Larger print"
              className="rounded border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#25221D] px-1.5 py-0.5 font-mono text-[11px]"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => setEditingNoteId(selectedCard.fileId)}
              className="inline-flex items-center gap-1 rounded border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#25221D] px-2 py-0.5 text-[11px]"
            >
              <PenLine className="h-3 w-3 text-[#8C6B32]" />
              Note
            </button>
            <button
              type="button"
              onClick={() => toggleStopInPath(selectedCard.fileId)}
              className="inline-flex items-center gap-1 rounded border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#25221D] px-2 py-0.5 text-[11px]"
            >
              <Route className="h-3 w-3 text-[#8C6B32]" />
              {pathIds.includes(selectedCard.fileId) ? 'Remove Stop' : 'Add Stop'}
            </button>
            <button
              type="button"
              onClick={() => onOpenLightbox(selectedFile, true)}
              className="inline-flex items-center gap-1 rounded bg-[#8C6B32] px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90"
            >
              <Layers className="h-3 w-3" />
              3D Depth
            </button>
          </div>
        </div>
      )}

      {/* Interactive Matte Light Table Stage */}
      <div
        ref={stageRef}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        className="relative h-[560px] sm:h-[620px] w-full overflow-hidden rounded-2xl border border-[#DFD7C8] dark:border-[#2C2924] bg-[#EFEAE0] dark:bg-[#13110F] select-none touch-none shadow-inner"
      >
        {/* Subtle top-left helper hint */}
        {!isPlaying && (
          <div className="pointer-events-none absolute top-3 left-3 z-20 rounded-md border border-[#DCD3C2] dark:border-[#2E2A24] bg-[#FAF8F4]/85 dark:bg-[#1C1A16]/85 px-2.5 py-1 text-[11px] text-[#6B655D] dark:text-[#A39B8E] backdrop-blur-xs">
            {connectMode
              ? 'Click photos in sequence to thread the documentary camera path.'
              : 'Drag prints to arrange · Double-click caption to jot a note · Drag backdrop to pan.'}
          </div>
        )}

        {/* Zoom controls bottom-right */}
        {!isPlaying && (
          <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-lg border border-[#DCD3C2] dark:border-[#2E2A24] bg-[#FAF8F4]/92 dark:bg-[#1C1A16]/92 p-1 backdrop-blur-xs shadow-xs">
            <button
              type="button"
              aria-label="Zoom out light table"
              onClick={() => setViewZoom((z) => Math.max(0.3, Number((z - 0.1).toFixed(2))))}
              className="rounded p-1.5 text-[#181715] dark:text-[#F4F0E8] hover:bg-[#EAE3D5] dark:hover:bg-[#2A2620]"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setViewZoom(fitBoardZoom);
                setViewPan({ x: 0, y: 0 });
              }}
              className="px-2 text-[11px] font-mono tabular-nums text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
            >
              {Math.round(viewZoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="Zoom in light table"
              onClick={() => setViewZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
              className="rounded p-1.5 text-[#181715] dark:text-[#F4F0E8] hover:bg-[#EAE3D5] dark:hover:bg-[#2A2620]"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Flythrough Caption Overlay */}
        {isPlaying && activeCaption && (
          <div className="absolute bottom-4 left-4 right-4 z-30 flex items-center justify-between gap-3 rounded-xl border border-white/15 bg-[#141311]/82 px-4 py-2.5 text-[#FAF8F4] backdrop-blur-md">
            <div className="flex items-center gap-3 min-w-0">
              <span className="font-mono text-xs font-semibold text-[#E3C184] tabular-nums shrink-0">
                {String(activeCaption.index).padStart(2, '0')} /{' '}
                {String(activeCaption.total).padStart(2, '0')}
              </span>
              <span className="truncate font-serif italic text-sm sm:text-base">
                {activeCaption.text}
              </span>
            </div>
            <div className="w-28 sm:w-40 h-1.5 rounded-full bg-white/15 overflow-hidden shrink-0">
              <div
                className="h-full bg-[#C29B57]"
                style={{ width: `${Math.round(playProgress * 100)}%` }}
              />
            </div>
          </div>
        )}

        {/* Logical 1600×1040 Light Table Surface */}
        <div
          data-board-bg="true"
          className="absolute left-0 top-0 origin-top-left"
          style={{
            width: `${BOARD_WIDTH}px`,
            height: `${BOARD_HEIGHT}px`,
            transform: boardTransform,
            backgroundImage:
              'radial-gradient(circle, rgba(110, 96, 76, 0.22) 1.2px, transparent 1.2px)',
            backgroundSize: '32px 32px',
          }}
        >
          {/* Dashed Antique-Gold Camera Path */}
          {curvedPathD && (
            <svg
              width={BOARD_WIDTH}
              height={BOARD_HEIGHT}
              className="pointer-events-none absolute inset-0 overflow-visible"
              style={{ zIndex: 999 }}
            >
              <path
                d={curvedPathD}
                fill="none"
                stroke="#8C6B32"
                strokeWidth={3}
                strokeDasharray="10 8"
                strokeLinecap="round"
                opacity={0.78}
              />
            </svg>
          )}

          {/* Tactile Photographic Prints */}
          {cards.map((card) => {
            const file = filesById.get(card.fileId);
            if (!file) return null;
            const stopIdx = pathIds.indexOf(card.fileId);
            const isSelected = selectedId === card.fileId;
            const widthPx = BASE_PRINT_WIDTH * card.scale;
            const isEditing = editingNoteId === card.fileId;
            const fallbackLabel = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');

            return (
              <div
                key={card.fileId}
                onPointerDown={(e) => handleCardPointerDown(e, card)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (!connectMode) onOpenLightbox(file);
                }}
                style={{
                  left: `${card.x}px`,
                  top: `${card.y}px`,
                  width: `${widthPx}px`,
                  zIndex: card.zIndex,
                  transform: `translate(-50%, -50%) rotate(${card.rotation}deg)`,
                }}
                className={`group absolute rounded-[4px] bg-[#FCFBF8] dark:bg-[#221F1B] p-2.5 pb-3 transition-shadow ${
                  connectMode ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
                } ${
                  isSelected
                    ? 'ring-2 ring-[#8C6B32] shadow-2xl'
                    : 'border border-[#DDD5C7] dark:border-[#353028] shadow-[0_12px_28px_rgba(24,20,14,0.18)] dark:shadow-[0_14px_32px_rgba(0,0,0,0.55)] hover:shadow-2xl'
                }`}
              >
                {/* Numbered camera path badge */}
                {stopIdx >= 0 && (
                  <span
                    className="pointer-events-none absolute -top-3 -right-3 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#FCFBF8] dark:border-[#181613] bg-[#8C6B32] font-mono text-xs font-bold text-white shadow-md"
                    title={`Camera stop #${stopIdx + 1}`}
                  >
                    {stopIdx + 1}
                  </span>
                )}

                {/* Quick Lightbox icon on hover */}
                {!isPlaying && !connectMode && (
                  <button
                    type="button"
                    aria-label={`Open ${file.name} in Lightbox`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenLightbox(file);
                    }}
                    className="opacity-0 group-hover:opacity-100 absolute top-4 right-4 z-10 rounded bg-black/65 p-1 text-white transition-opacity"
                  >
                    <Maximize2 className="h-3 w-3" />
                  </button>
                )}

                <div className="overflow-hidden rounded-[2px] bg-[#EAE3D5] dark:bg-[#191714]">
                  <img
                    src={
                      isPlaying
                        ? file.blobUrl || file.thumbnailUrl
                        : file.thumbnailUrl || file.blobUrl
                    }
                    alt={file.name}
                    draggable={false}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-auto max-h-[240px] object-cover block pointer-events-none"
                  />
                </div>

                {/* Editorial caption / pencil note */}
                <div
                  className="mt-2 px-1 text-center"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingNoteId(card.fileId);
                  }}
                >
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      maxLength={60}
                      value={card.note}
                      placeholder="Write a note..."
                      onChange={(e) => updateCard(card.fileId, { note: e.target.value })}
                      onBlur={() => setEditingNoteId(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Escape') setEditingNoteId(null);
                      }}
                      className="w-full rounded border border-[#C29B57] bg-white dark:bg-[#141311] px-1.5 py-0.5 text-center font-serif italic text-xs text-[#181715] dark:text-[#F4F0E8] outline-none"
                    />
                  ) : (
                    <p
                      className={`truncate ${
                        card.note
                          ? 'font-serif italic text-[13px] text-[#2F2A24] dark:text-[#EDE7DB]'
                          : 'font-mono text-[10px] text-[#7A7368] dark:text-[#9F978A]'
                      }`}
                    >
                      {card.note || fallbackLabel}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
