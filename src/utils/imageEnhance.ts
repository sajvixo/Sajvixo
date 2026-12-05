import type { EnhancePreset, WorkspaceFile } from '../types/workspace';
import type { ImageWorkerRequest, ImageWorkerResponse } from '../workers/imageWorker';

export interface EnhancePresetMeta {
  id: EnhancePreset;
  label: string;
  description: string;
}

export const ENHANCE_PRESETS: EnhancePresetMeta[] = [
  {
    id: 'natural',
    label: 'Auto Studio',
    description: 'Balanced contrast stretch, shadow lift, and natural vibrance',
  },
  {
    id: 'crisp',
    label: 'Crisp Clarity',
    description: 'Stronger dynamic range and sharp micro-detail boost',
  },
  {
    id: 'warm',
    label: 'Warm Editorial',
    description: 'Subtle golden warmth with soft film contrast',
  },
  {
    id: 'vivid',
    label: 'Vivid Punch',
    description: 'Rich color depth and crisp highlight punch',
  },
];

interface PresetParams {
  stretchStrength: number;
  shadowLift: number;
  vibrance: number;
  sharpen: number;
  rGain: number;
  gGain: number;
  bGain: number;
}

const PRESET_PARAMS: Record<EnhancePreset, PresetParams> = {
  natural: {
    stretchStrength: 0.72,
    shadowLift: 0.14,
    vibrance: 0.18,
    sharpen: 0.22,
    rGain: 1.008,
    gGain: 1.002,
    bGain: 0.995,
  },
  crisp: {
    stretchStrength: 0.88,
    shadowLift: 0.12,
    vibrance: 0.14,
    sharpen: 0.4,
    rGain: 1,
    gGain: 1,
    bGain: 1.01,
  },
  warm: {
    stretchStrength: 0.74,
    shadowLift: 0.16,
    vibrance: 0.16,
    sharpen: 0.24,
    rGain: 1.045,
    gGain: 1.012,
    bGain: 0.955,
  },
  vivid: {
    stretchStrength: 0.84,
    shadowLift: 0.15,
    vibrance: 0.32,
    sharpen: 0.3,
    rGain: 1.01,
    gGain: 1,
    bGain: 1.005,
  },
};

function computeBoundsFromHistogram(
  hist: Uint32Array,
  count: number,
  sum: number,
  lowPercentile = 0.015,
  highPercentile = 0.985
): { minLum: number; maxLum: number; meanLum: number } {
  if (count === 0) return { minLum: 0, maxLum: 255, meanLum: 128 };

  const lowTarget = Math.floor(count * lowPercentile);
  const highTarget = Math.ceil(count * highPercentile);

  let cumulative = 0;
  let minLum = 0;
  for (let v = 0; v < 256; v++) {
    cumulative += hist[v];
    if (cumulative >= lowTarget) {
      minLum = v;
      break;
    }
  }

  cumulative = 0;
  let maxLum = 255;
  for (let v = 0; v < 256; v++) {
    cumulative += hist[v];
    if (cumulative >= highTarget) {
      maxLum = v;
      break;
    }
  }

  // Prevent noisy over-stretching on nearly solid images
  if (maxLum - minLum < 18) {
    return { minLum: 0, maxLum: 255, meanLum: sum / count };
  }

  return { minLum, maxLum, meanLum: sum / count };
}

export function computeHistogramBounds(
  luminances: Uint8Array,
  lowPercentile = 0.015,
  highPercentile = 0.985
): { minLum: number; maxLum: number; meanLum: number } {
  const count = luminances.length;
  if (count === 0) return { minLum: 0, maxLum: 255, meanLum: 128 };

  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const val = luminances[i];
    hist[val] += 1;
    sum += val;
  }

  return computeBoundsFromHistogram(hist, count, sum, lowPercentile, highPercentile);
}

/**
 * Pure RGBA pixel enhancement pipeline (LUT-accelerated for 5–8x faster throughput):
 * 1) Single-pass integer histogram & 256-entry tone-curve LUT (eliminates per-pixel Math.sin)
 * 2) Subtle color balance & skin-friendly vibrance
 * 3) Fast 3x3 unsharp-mask clarity filter
 */
export function enhanceRgbaPixels(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  preset: EnhancePreset = 'natural'
): Uint8ClampedArray {
  const pixelCount = width * height;
  if (pixelCount === 0 || source.length < pixelCount * 4) {
    return new Uint8ClampedArray(source);
  }

  const params = PRESET_PARAMS[preset];
  const hist = new Uint32Array(256);
  let lumSum = 0;
  const totalBytes = pixelCount * 4;

  // Single pass integer BT.601 luminance histogram — zero per-pixel buffer allocation
  for (let idx = 0; idx < totalBytes; idx += 4) {
    const lum = (77 * source[idx] + 150 * source[idx + 1] + 29 * source[idx + 2] + 128) >> 8;
    hist[lum] += 1;
    lumSum += lum;
  }

  const { minLum, maxLum, meanLum } = computeBoundsFromHistogram(hist, pixelCount, lumSum);
  const invSpan = 1 / Math.max(18, maxLum - minLum);
  const darknessBoost = meanLum < 110 ? ((110 - meanLum) / 110) * params.shadowLift : 0;

  // Precompute 256-entry luminance scale LUT (256 Math.sin calls instead of ~10,000,000)
  const scaleLut = new Float32Array(256);
  const stretch = params.stretchStrength;
  const twoPi = Math.PI * 2;
  for (let v = 0; v < 256; v++) {
    const safeLum = v < 1 ? 1 : v;
    let normLum = (safeLum - minLum) * invSpan;
    if (normLum < 0) normLum = 0;
    else if (normLum > 1) normLum = 1;

    let curved =
      normLum +
      darknessBoost * (1 - normLum) * normLum * 2.2 -
      0.04 * Math.sin(normLum * twoPi);
    if (curved < 0) curved = 0;
    else if (curved > 1) curved = 1;

    const targetLum = curved * 255;
    const blended = safeLum + (targetLum - safeLum) * stretch;
    scaleLut[v] = blended / safeLum;
  }

  const rGain = params.rGain;
  const gGain = params.gGain;
  const bGain = params.bGain;
  const vibrance = params.vibrance;
  const inv3 = 1 / 3;

  // Step 1 & 2: Tone & Vibrance pass (Uint8ClampedArray clamps natively in C++)
  const toneAdjusted = new Uint8ClampedArray(source.length);
  for (let idx = 0; idx < totalBytes; idx += 4) {
    const a = source[idx + 3];
    const r = source[idx];
    const g = source[idx + 1];
    const b = source[idx + 2];

    if (a === 0) {
      toneAdjusted[idx] = r;
      toneAdjusted[idx + 1] = g;
      toneAdjusted[idx + 2] = b;
      toneAdjusted[idx + 3] = 0;
      continue;
    }

    const lumIdx = (77 * r + 150 * g + 29 * b + 128) >> 8;
    const lumScale = scaleLut[lumIdx];

    let nr = r * lumScale * rGain;
    let ng = g * lumScale * gGain;
    let nb = b * lumScale * bGain;

    const maxCh = nr > ng ? (nr > nb ? nr : nb) : ng > nb ? ng : nb;
    const minCh = nr < ng ? (nr < nb ? nr : nb) : ng < nb ? ng : nb;
    const sat = maxCh > 0 ? (maxCh - minCh) / maxCh : 0;
    const avg = (nr + ng + nb) * inv3;
    const vibFactor = vibrance * (1 - sat * 0.75);

    toneAdjusted[idx] = nr + (nr - avg) * vibFactor + 0.5;
    toneAdjusted[idx + 1] = ng + (ng - avg) * vibFactor + 0.5;
    toneAdjusted[idx + 2] = nb + (nb - avg) * vibFactor + 0.5;
    toneAdjusted[idx + 3] = a;
  }

  // Step 3: Fast unrolled 3x3 unsharp-mask clarity pass for interior pixels
  if (params.sharpen <= 0 || width < 3 || height < 3) {
    return toneAdjusted;
  }

  const output = new Uint8ClampedArray(toneAdjusted);
  const k = params.sharpen;
  const rowStride = width * 4;
  const maxY = height - 1;
  const maxXBytes = (width - 1) * 4;

  for (let y = 1; y < maxY; y++) {
    const rowBase = y * rowStride;
    for (let xOff = 4; xOff < maxXBytes; xOff += 4) {
      const idx = rowBase + xOff;
      const left = idx - 4;
      const right = idx + 4;
      const up = idx - rowStride;
      const down = idx + rowStride;

      const c0 = toneAdjusted[idx];
      const n0 = (toneAdjusted[left] + toneAdjusted[right] + toneAdjusted[up] + toneAdjusted[down]) * 0.25;
      output[idx] = c0 + (c0 - n0) * k + 0.5;

      const c1 = toneAdjusted[idx + 1];
      const n1 =
        (toneAdjusted[left + 1] +
          toneAdjusted[right + 1] +
          toneAdjusted[up + 1] +
          toneAdjusted[down + 1]) *
        0.25;
      output[idx + 1] = c1 + (c1 - n1) * k + 0.5;

      const c2 = toneAdjusted[idx + 2];
      const n2 =
        (toneAdjusted[left + 2] +
          toneAdjusted[right + 2] +
          toneAdjusted[up + 2] +
          toneAdjusted[down + 2]) *
        0.25;
      output[idx + 2] = c2 + (c2 - n2) * k + 0.5;
    }
  }

  return output;
}

export function canEnhanceWorkspaceImage(
  file: Pick<WorkspaceFile, 'category' | 'extension'>
): boolean {
  if (file.category !== 'image') return false;
  const ext = file.extension.toLowerCase();
  // Avoid rasterizing vector SVGs or stripping animation frames from GIFs
  return ext !== 'svg' && ext !== 'gif';
}

/* ==========================================================================
 * Off-Main-Thread Image Worker Pool (prevents UI freezing during batch jobs)
 * ========================================================================== */

interface PendingWorkerJob {
  request: ImageWorkerRequest;
  transfer: ArrayBuffer;
  signal?: AbortSignal;
  timeoutId: ReturnType<typeof setTimeout> | null;
  onAbort?: () => void;
  settled: boolean;
  resolve: (value: Extract<ImageWorkerResponse, { type: 'ok' }>) => void;
  reject: (err: Error) => void;
}

const WORKER_JOB_TIMEOUT_MS = 12_000;

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  currentJob: PendingWorkerJob | null;
}

let workerPoolDisabled = false;
let nextJobId = 1;
const workerSlots: WorkerSlot[] = [];
const jobQueue: PendingWorkerJob[] = [];
let idleCleanupTimer: ReturnType<typeof setTimeout> | null = null;

export function getImageProcessingConcurrency(): number {
  if (typeof navigator === 'undefined') return 2;
  const cores = navigator.hardwareConcurrency || 4;
  return Math.max(2, Math.min(3, cores - 1));
}

function canUseImageWorkers(): boolean {
  if (workerPoolDisabled) return false;
  return (
    typeof window !== 'undefined' &&
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof createImageBitmap === 'function'
  );
}

function scheduleIdleWorkerCleanup(): void {
  if (idleCleanupTimer) clearTimeout(idleCleanupTimer);
  idleCleanupTimer = setTimeout(() => {
    if (jobQueue.length > 0 || workerSlots.some((s) => s.busy)) return;
    while (workerSlots.length > 0) {
      const slot = workerSlots.pop();
      slot?.worker.terminate();
    }
    idleCleanupTimer = null;
  }, 12_000);
}

function cleanupJob(job: PendingWorkerJob): void {
  if (job.timeoutId !== null) {
    clearTimeout(job.timeoutId);
    job.timeoutId = null;
  }
  if (job.signal && job.onAbort) {
    job.signal.removeEventListener('abort', job.onAbort);
    job.onAbort = undefined;
  }
}

function failWorkerSlot(slot: WorkerSlot, reason: string, disablePool: boolean): void {
  const job = slot.currentJob;
  slot.currentJob = null;
  slot.busy = false;
  const idx = workerSlots.indexOf(slot);
  if (idx !== -1) workerSlots.splice(idx, 1);
  try {
    slot.worker.terminate();
  } catch {
    // ignore terminate errors
  }
  if (disablePool) {
    workerPoolDisabled = true;
  }
  if (job && !job.settled) {
    job.settled = true;
    cleanupJob(job);
    job.reject(new Error(reason));
  }
  if (disablePool) {
    while (jobQueue.length > 0) {
      const queued = jobQueue.shift();
      if (queued && !queued.settled) {
        queued.settled = true;
        cleanupJob(queued);
        queued.reject(new Error(reason));
      }
    }
  } else {
    pumpWorkerQueue();
  }
}

function createWorkerSlot(): WorkerSlot | null {
  try {
    const worker = new Worker(new URL('../workers/imageWorker.ts', import.meta.url), {
      type: 'module',
    });
    const slot: WorkerSlot = { worker, busy: false, currentJob: null };

    worker.onmessage = (event: MessageEvent<ImageWorkerResponse>) => {
      const msg = event.data;
      const job = slot.currentJob;
      slot.currentJob = null;
      slot.busy = false;
      if (job && !job.settled && job.request.id === msg.id) {
        job.settled = true;
        cleanupJob(job);
        if (msg.type === 'ok') {
          job.resolve(msg);
        } else {
          job.reject(new Error(msg.message));
        }
      }
      pumpWorkerQueue();
    };

    worker.onerror = () => {
      failWorkerSlot(slot, 'Image worker unavailable', true);
    };

    worker.onmessageerror = () => {
      failWorkerSlot(slot, 'Image worker message error', true);
    };

    workerSlots.push(slot);
    return slot;
  } catch {
    workerPoolDisabled = true;
    return null;
  }
}

function pumpWorkerQueue(): void {
  while (jobQueue.length > 0 && jobQueue[0].settled) {
    jobQueue.shift();
  }
  if (jobQueue.length === 0) {
    scheduleIdleWorkerCleanup();
    return;
  }
  const maxWorkers = getImageProcessingConcurrency();
  let slot = workerSlots.find((s) => !s.busy) ?? null;
  if (!slot && workerSlots.length < maxWorkers) {
    slot = createWorkerSlot();
  }
  if (!slot) return;

  const job = jobQueue.shift();
  if (!job || job.settled) return;
  if (idleCleanupTimer) {
    clearTimeout(idleCleanupTimer);
    idleCleanupTimer = null;
  }

  slot.busy = true;
  slot.currentJob = job;
  job.timeoutId = setTimeout(() => {
    if (!job.settled) {
      failWorkerSlot(slot!, 'Image worker timed out', true);
    }
  }, WORKER_JOB_TIMEOUT_MS);
  try {
    slot.worker.postMessage(job.request, [job.transfer]);
  } catch {
    failWorkerSlot(slot, 'Image worker dispatch failed', true);
  }
}

function runInImageWorker(
  requestFactory: (id: number, copyBuffer: ArrayBuffer) => ImageWorkerRequest,
  sourceBytes: Uint8Array,
  signal?: AbortSignal
): Promise<Extract<ImageWorkerResponse, { type: 'ok' }>> {
  if (signal?.aborted) {
    return Promise.reject(
      new Error('Cloud Vault operation was cancelled. Your previous saved vault is untouched.')
    );
  }
  // Transfer a fresh copy so the caller's workspace Uint8Array stays intact and undetached
  const copy = new Uint8Array(sourceBytes.byteLength);
  copy.set(sourceBytes);
  const transfer = copy.buffer;
  const id = nextJobId++;
  const request = requestFactory(id, transfer);

  return new Promise((resolve, reject) => {
    const job: PendingWorkerJob = {
      request,
      transfer,
      signal,
      timeoutId: null,
      settled: false,
      resolve,
      reject,
    };
    if (signal) {
      const onAbort = () => {
        if (job.settled) return;
        job.settled = true;
        cleanupJob(job);
        const activeSlot = workerSlots.find((s) => s.currentJob === job);
        if (activeSlot) {
          activeSlot.currentJob = null;
          activeSlot.busy = false;
          const idx = workerSlots.indexOf(activeSlot);
          if (idx !== -1) workerSlots.splice(idx, 1);
          try {
            activeSlot.worker.terminate();
          } catch {
            // ignore
          }
          pumpWorkerQueue();
        }
        reject(
          new Error('Cloud Vault operation was cancelled. Your previous saved vault is untouched.')
        );
      };
      job.onAbort = onAbort;
      signal.addEventListener('abort', onAbort, { once: true });
    }
    jobQueue.push(job);
    pumpWorkerQueue();
  });
}

function toBlobPart(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function enhanceImageBytes(
  sourceBytes: Uint8Array,
  mimeType: string,
  preset: EnhancePreset = 'natural',
  options: { maxEdge?: number; quality?: number } = {}
): Promise<{
  data: Uint8Array;
  mimeType: string;
  blobUrl: string;
  width: number;
  height: number;
}> {
  const maxEdge = options.maxEdge ?? 2400;
  const quality = options.quality ?? 0.88;

  if (canUseImageWorkers()) {
    try {
      const resp = await runInImageWorker(
        (id, buffer) => ({
          type: 'enhance',
          id,
          buffer,
          mimeType,
          preset,
          maxEdge,
          quality,
        }),
        sourceBytes
      );
      const outBytes = new Uint8Array(resp.buffer);
      const blobUrl = URL.createObjectURL(new Blob([resp.buffer], { type: resp.mimeType }));
      return {
        data: outBytes,
        mimeType: resp.mimeType,
        blobUrl,
        width: resp.width,
        height: resp.height,
      };
    } catch {
      // Fall back to main-thread canvas below
    }
  }

  const srcBlob = new Blob([toBlobPart(sourceBytes)], { type: mimeType || 'image/jpeg' });
  const srcUrl = URL.createObjectURL(srcBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image for enhancement.'));
      el.src = srcUrl;
    });

    const scale = Math.min(1, maxEdge / Math.max(1, img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const enhancedPixels = enhanceRgbaPixels(imageData.data, width, height, preset);
    const outImageData = new ImageData(
      enhancedPixels as Uint8ClampedArray<ArrayBuffer>,
      width,
      height
    );
    ctx.putImageData(outImageData, 0, 0);

    const outMime =
      mimeType === 'image/png' || mimeType === 'image/webp' ? mimeType : 'image/jpeg';

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode enhanced image.'))),
        outMime,
        quality
      );
    });

    canvas.width = 0;
    canvas.height = 0;

    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    const blobUrl = URL.createObjectURL(outBlob);

    return {
      data: outBytes,
      mimeType: outMime,
      blobUrl,
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(srcUrl);
  }
}

/**
 * Produces a lightweight, crisp cloud copy of a raster photo without mutating local files.
 * Executes off the main thread in an OffscreenCanvas Web Worker pool when supported.
 * Returns original bytes untouched if decoding fails or re-encoding does not reduce byte size.
 */
export async function optimizeImageForCloud(
  sourceBytes: Uint8Array,
  mimeType: string,
  options: {
    maxEdge?: number;
    quality?: number;
    minBytesToOptimize?: number;
    signal?: AbortSignal;
  } = {}
): Promise<{ data: Uint8Array; mimeType: string; optimized: boolean }> {
  const maxEdge = options.maxEdge ?? 1920;
  const quality = options.quality ?? 0.8;
  const minBytes = options.minBytesToOptimize ?? 220 * 1024;

  if (options.signal?.aborted) {
    throw new Error('Cloud Vault operation was cancelled. Your previous saved vault is untouched.');
  }

  if (
    sourceBytes.byteLength < minBytes ||
    mimeType === 'image/gif' ||
    mimeType === 'image/svg+xml'
  ) {
    return { data: sourceBytes, mimeType, optimized: false };
  }

  if (canUseImageWorkers()) {
    try {
      const resp = await runInImageWorker(
        (id, buffer) => ({
          type: 'optimize',
          id,
          buffer,
          mimeType,
          maxEdge,
          quality,
        }),
        sourceBytes,
        options.signal
      );
      if (resp.optimized && resp.buffer.byteLength > 0) {
        return {
          data: new Uint8Array(resp.buffer),
          mimeType: resp.mimeType,
          optimized: true,
        };
      }
      return { data: sourceBytes, mimeType, optimized: false };
    } catch (err) {
      if (options.signal?.aborted) throw err;
      // Fall back to main-thread canvas below
    }
  }

  if (typeof document === 'undefined') {
    return { data: sourceBytes, mimeType, optimized: false };
  }

  const srcBlob = new Blob([toBlobPart(sourceBytes)], { type: mimeType || 'image/jpeg' });
  const srcUrl = URL.createObjectURL(srcBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Decode failed'));
      el.src = srcUrl;
    });

    const scale = Math.min(1, maxEdge / Math.max(1, img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { data: sourceBytes, mimeType, optimized: false };
    }
    ctx.drawImage(img, 0, 0, width, height);

    // Prefer WebP for transparent PNGs/WebPs when supported, otherwise crisp JPEG
    const preferredMime =
      mimeType === 'image/png' || mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';

    const outBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), preferredMime, quality);
    });

    canvas.width = 0;
    canvas.height = 0;

    if (!outBlob) {
      return { data: sourceBytes, mimeType, optimized: false };
    }

    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    if (outBytes.byteLength < sourceBytes.byteLength * 0.92) {
      return {
        data: outBytes,
        mimeType: outBlob.type || preferredMime,
        optimized: true,
      };
    }
    return { data: sourceBytes, mimeType, optimized: false };
  } catch {
    return { data: sourceBytes, mimeType, optimized: false };
  } finally {
    URL.revokeObjectURL(srcUrl);
  }
}
