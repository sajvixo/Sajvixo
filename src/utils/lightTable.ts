/**
 * Pure spatial layout & documentary camera-path math for the Photographer's Light Table,
 * plus offscreen Canvas 2D + MediaRecorder flythrough video exporter.
 */

export type LightTableLayoutPreset = 'scatter' | 'proof' | 'pile';

export interface LightTableCard {
  fileId: string;
  /** Center X in logical table coordinates. */
  x: number;
  /** Center Y in logical table coordinates. */
  y: number;
  /** Tilt angle in degrees (-25 .. 25). */
  rotation: number;
  /** Print size multiplier (0.75 .. 1.45). */
  scale: number;
  zIndex: number;
  /** Optional pencil note printed below the photograph. */
  note: string;
}

export interface CameraPose {
  centerX: number;
  centerY: number;
  zoom: number;
  rotation: number;
  activeStopIndex: number;
  isHolding: boolean;
}

export const BOARD_WIDTH = 1600;
export const BOARD_HEIGHT = 1040;
export const BASE_PRINT_WIDTH = 228;

/** Deterministic FNV-1a string hash returning [0..1). */
function hashUnit(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

export function easeInOutCubic(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/**
 * Generates deterministic initial print placements for the given file IDs.
 */
export function computeLightTableLayout(
  fileIds: string[],
  preset: LightTableLayoutPreset = 'scatter',
  existingNotes?: Record<string, string>,
  boardWidth = BOARD_WIDTH,
  boardHeight = BOARD_HEIGHT
): LightTableCard[] {
  const count = fileIds.length;
  if (count === 0) return [];

  const padX = 180;
  const padY = 165;
  const usableW = Math.max(400, boardWidth - padX * 2);
  const usableH = Math.max(320, boardHeight - padY * 2);

  if (preset === 'pile') {
    const cx = boardWidth / 2;
    const cy = boardHeight / 2;
    return fileIds.map((fileId, i) => {
      const rx = (hashUnit(`${fileId}:px`) - 0.5) * 92;
      const ry = (hashUnit(`${fileId}:py`) - 0.5) * 68;
      const rot = (hashUnit(`${fileId}:pr`) - 0.5) * 22;
      return {
        fileId,
        x: Math.round(cx + rx),
        y: Math.round(cy + ry),
        rotation: Number(rot.toFixed(1)),
        scale: 1.05,
        zIndex: i + 1,
        note: existingNotes?.[fileId] ?? '',
      };
    });
  }

  const cols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(count * (usableW / usableH)))));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = usableW / cols;
  const cellH = usableH / rows;

  return fileIds.map((fileId, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const baseX = padX + cellW * (col + 0.5);
    const baseY = padY + cellH * (row + 0.5);

    if (preset === 'proof') {
      return {
        fileId,
        x: Math.round(baseX),
        y: Math.round(baseY),
        rotation: 0,
        scale: count > 12 ? 0.85 : 0.96,
        zIndex: i + 1,
        note: existingNotes?.[fileId] ?? '',
      };
    }

    // Editorial scatter: natural print drift + subtle tilt
    const jitterX = (hashUnit(`${fileId}:sx`) - 0.5) * Math.min(82, cellW * 0.34);
    const jitterY = (hashUnit(`${fileId}:sy`) - 0.5) * Math.min(64, cellH * 0.32);
    const rot = (hashUnit(`${fileId}:sr`) - 0.5) * 11;
    const scale = 0.9 + hashUnit(`${fileId}:ss`) * 0.22;

    return {
      fileId,
      x: Math.round(Math.max(130, Math.min(boardWidth - 130, baseX + jitterX))),
      y: Math.round(Math.max(130, Math.min(boardHeight - 130, baseY + jitterY))),
      rotation: Number(rot.toFixed(1)),
      scale: Number(scale.toFixed(2)),
      zIndex: i + 1,
      note: existingNotes?.[fileId] ?? '',
    };
  });
}

/**
 * Computes a smooth hold-and-glide documentary camera pose along ordered path stops.
 * Each stop holds gently on the photograph (with subtle micro push-in), then eases across
 * the table to the next stop with a brief gentle pull-back mid-flight.
 */
export function computeCameraPoseAtProgress(
  pathIds: string[],
  cardsById: Map<string, LightTableCard>,
  progress01: number
): CameraPose {
  const stops = pathIds
    .map((id) => cardsById.get(id))
    .filter((c): c is LightTableCard => Boolean(c));

  if (stops.length === 0) {
    return {
      centerX: BOARD_WIDTH / 2,
      centerY: BOARD_HEIGHT / 2,
      zoom: 1,
      rotation: 0,
      activeStopIndex: 0,
      isHolding: true,
    };
  }

  const clamped = Math.max(0, Math.min(1, progress01));
  if (stops.length === 1) {
    const s = stops[0];
    return {
      centerX: s.x,
      centerY: s.y,
      zoom: (1.72 / s.scale) * (1 + clamped * 0.06),
      rotation: -s.rotation * 0.55,
      activeStopIndex: 0,
      isHolding: true,
    };
  }

  // Timeline weights: each stop holds for 1.25 units; each glide takes 1.0 unit
  const holdWeight = 1.25;
  const glideWeight = 1.0;
  const totalWeight = stops.length * holdWeight + (stops.length - 1) * glideWeight;
  let cursor = clamped * totalWeight;

  for (let i = 0; i < stops.length; i++) {
    const curr = stops[i];
    const baseZoom = Math.max(1.25, Math.min(2.4, 1.82 / curr.scale));
    if (cursor <= holdWeight || i === stops.length - 1) {
      const local = Math.min(1, cursor / holdWeight);
      return {
        centerX: curr.x,
        centerY: curr.y,
        zoom: baseZoom * (1 + local * 0.065),
        rotation: -curr.rotation * 0.62,
        activeStopIndex: i,
        isHolding: true,
      };
    }
    cursor -= holdWeight;

    const next = stops[i + 1];
    if (cursor <= glideWeight) {
      const u = easeInOutCubic(cursor / glideWeight);
      const nextZoom = Math.max(1.25, Math.min(2.4, 1.82 / next.scale));
      const linearZoom = baseZoom * 1.065 * (1 - u) + nextZoom * u;
      // Gentle aerial lift mid-glide between prints
      const dist = Math.hypot(next.x - curr.x, next.y - curr.y);
      const liftFactor = Math.min(0.42, (dist / 950) * 0.34);
      const dip = Math.sin(u * Math.PI) * liftFactor;
      return {
        centerX: curr.x + (next.x - curr.x) * u,
        centerY: curr.y + (next.y - curr.y) * u,
        zoom: Math.max(0.75, linearZoom * (1 - dip)),
        rotation: -(curr.rotation * (1 - u) + next.rotation * u) * 0.62,
        activeStopIndex: u < 0.5 ? i : i + 1,
        isHolding: false,
      };
    }
    cursor -= glideWeight;
  }

  const last = stops[stops.length - 1];
  return {
    centerX: last.x,
    centerY: last.y,
    zoom: 1.82 / last.scale,
    rotation: -last.rotation * 0.62,
    activeStopIndex: stops.length - 1,
    isHolding: true,
  };
}

/**
 * Generates an SVG quadratic Bezier path linking ordered camera stops on the light table.
 */
export function buildCurvedPathSvg(
  pathIds: string[],
  cardsById: Map<string, LightTableCard>
): string {
  const pts = pathIds
    .map((id) => cardsById.get(id))
    .filter((c): c is LightTableCard => Boolean(c));
  if (pts.length < 2) return '';

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const mx = (prev.x + curr.x) / 2;
    const my = (prev.y + curr.y) / 2;
    const dx = curr.x - prev.x;
    const dy = curr.y - prev.y;
    const bend = (i % 2 === 0 ? 1 : -1) * Math.min(48, Math.hypot(dx, dy) * 0.08);
    const nx = Math.hypot(dx, dy) > 1 ? -dy / Math.hypot(dx, dy) : 0;
    const ny = Math.hypot(dx, dy) > 1 ? dx / Math.hypot(dx, dy) : 0;
    d += ` Q ${(mx + nx * bend).toFixed(1)} ${(my + ny * bend).toFixed(1)} ${curr.x} ${curr.y}`;
  }
  return d;
}

export interface FlythroughExportOptions {
  cards: LightTableCard[];
  pathIds: string[];
  imageUrlsById: Map<string, string>;
  namesById: Map<string, string>;
  darkTheme: boolean;
  secondsPerStop?: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

async function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Exports the photographer's light table documentary camera flythrough as a real .webm video.
 */
export async function exportLightTableFlythroughVideo({
  cards,
  pathIds,
  imageUrlsById,
  namesById,
  darkTheme,
  secondsPerStop = 2.6,
  onProgress,
  signal,
}: FlythroughExportOptions): Promise<Blob> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording is not supported in this browser.');
  }
  if (pathIds.length === 0) {
    throw new Error('Add at least one photo to the camera path before exporting.');
  }

  const width = 1280;
  const height = 720;
  const fps = 30;
  const totalSec = Math.max(3, pathIds.length * secondsPerStop);
  const totalFrames = Math.round(totalSec * fps);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create video canvas.');

  onProgress?.(4);

  // Preload all board images
  const loadedImgs = new Map<string, HTMLImageElement>();
  await Promise.all(
    cards.map(async (c) => {
      const url = imageUrlsById.get(c.fileId);
      if (!url) return;
      const img = await loadImage(url);
      if (img) loadedImgs.set(c.fileId, img);
    })
  );

  if (signal?.aborted) throw new Error('Export cancelled.');

  const mimeCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 4_500_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = () => reject(new Error('MediaRecorder failed during flythrough export.'));
  });

  const sortedCards = [...cards].sort((a, b) => a.zIndex - b.zIndex);
  const cardsById = new Map(cards.map((c) => [c.fileId, c]));
  const pathPoints = pathIds
    .map((id) => cardsById.get(id))
    .filter((c): c is LightTableCard => Boolean(c));

  const bgColor = darkTheme ? '#141210' : '#EFEAE0';
  const dotColor = darkTheme ? 'rgba(216, 200, 170, 0.10)' : 'rgba(92, 82, 68, 0.14)';
  const paperColor = darkTheme ? '#211E1A' : '#FCFBF8';
  const noteColor = darkTheme ? '#DDD5C7' : '#3C3730';
  const frameStroke = darkTheme ? 'rgba(255,255,255,0.12)' : 'rgba(24,23,21,0.10)';

  recorder.start(250);

  const frameDelayMs = Math.round(1000 / fps);
  const startWall = performance.now();

  for (let f = 0; f <= totalFrames; f++) {
    if (signal?.aborted) {
      recorder.stop();
      throw new Error('Export cancelled.');
    }

    const t = f / totalFrames;
    const pose = computeCameraPoseAtProgress(pathIds, cardsById, t);

    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);

    // Apply virtual camera transform centered on canvas
    ctx.translate(width / 2, height / 2);
    ctx.rotate((pose.rotation * Math.PI) / 180);
    ctx.scale(pose.zoom, pose.zoom);
    ctx.translate(-pose.centerX, -pose.centerY);

    // Subtle matte drafting table dot grid
    ctx.fillStyle = dotColor;
    for (let gx = 0; gx <= BOARD_WIDTH; gx += 40) {
      for (let gy = 0; gy <= BOARD_HEIGHT; gy += 40) {
        ctx.fillRect(gx - 1, gy - 1, 2, 2);
      }
    }

    // Dashed antique-gold path behind prints
    if (pathPoints.length >= 2) {
      ctx.save();
      ctx.strokeStyle = darkTheme ? 'rgba(194,155,87,0.45)' : 'rgba(140,107,50,0.42)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 8]);
      ctx.beginPath();
      ctx.moveTo(pathPoints[0].x, pathPoints[0].y);
      for (let i = 1; i < pathPoints.length; i++) {
        ctx.lineTo(pathPoints[i].x, pathPoints[i].y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Draw photographic prints with ivory borders & contact shadows
    for (const card of sortedCards) {
      const img = loadedImgs.get(card.fileId);
      const pw = BASE_PRINT_WIDTH * card.scale;
      const aspect = img && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 4 / 3;
      const clampedAspect = Math.max(0.68, Math.min(1.65, aspect));
      const innerW = pw - 20;
      const innerH = innerW / clampedAspect;
      const ph = innerH + 40;

      ctx.save();
      ctx.translate(card.x, card.y);
      ctx.rotate((card.rotation * Math.PI) / 180);

      ctx.shadowColor = darkTheme ? 'rgba(0,0,0,0.55)' : 'rgba(24,20,14,0.20)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 9;
      ctx.fillStyle = paperColor;
      ctx.fillRect(-pw / 2, -ph / 2, pw, ph);

      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = frameStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);

      if (img) {
        ctx.drawImage(img, -innerW / 2, -ph / 2 + 10, innerW, innerH);
      }

      const label = (card.note || namesById.get(card.fileId) || '')
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .slice(0, 34);
      ctx.fillStyle = noteColor;
      ctx.font = card.note ? 'italic 12px Georgia, serif' : '10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, 0, ph / 2 - 11);

      ctx.restore();
    }

    ctx.restore();

    // Subtle editorial caption ribbon at bottom
    const activeStop = pathPoints[pose.activeStopIndex];
    if (activeStop) {
      const caption =
        activeStop.note ||
        (namesById.get(activeStop.fileId) || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      ctx.save();
      ctx.fillStyle = 'rgba(20, 18, 16, 0.72)';
      ctx.fillRect(32, height - 58, Math.min(540, Math.max(210, caption.length * 10 + 90)), 34);
      ctx.fillStyle = '#E3C184';
      ctx.font = '600 12px ui-monospace, monospace';
      ctx.fillText(
        `${String(pose.activeStopIndex + 1).padStart(2, '0')} / ${String(pathPoints.length).padStart(2, '0')}`,
        46,
        height - 37
      );
      ctx.fillStyle = '#FAF8F4';
      ctx.font = 'italic 14px Georgia, serif';
      ctx.fillText(caption.slice(0, 44), 108, height - 37);
      ctx.restore();
    }

    if (f % 3 === 0 || f === totalFrames) {
      onProgress?.(Math.min(98, 8 + Math.round((f / totalFrames) * 90)));
    }

    const targetWall = startWall + (f + 1) * frameDelayMs;
    const waitMs = Math.max(0, Math.min(35, targetWall - performance.now()));
    await new Promise((r) => setTimeout(r, waitMs));
  }

  recorder.stop();
  const blob = await stopPromise;
  onProgress?.(100);
  return blob;
}
