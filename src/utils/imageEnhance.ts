import type { EnhancePreset, WorkspaceFile } from '../types/workspace';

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

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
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

/**
 * Pure RGBA pixel enhancement pipeline:
 * 1) Percentile auto-levels + adaptive shadow lift
 * 2) Subtle color balance & skin-friendly vibrance
 * 3) 3x3 unsharp-mask clarity filter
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
  const luminances = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    const lum = 0.299 * source[idx] + 0.587 * source[idx + 1] + 0.114 * source[idx + 2];
    luminances[i] = clampByte(lum);
  }

  const { minLum, maxLum, meanLum } = computeHistogramBounds(luminances);
  const span = Math.max(18, maxLum - minLum);
  const darknessBoost = meanLum < 110 ? ((110 - meanLum) / 110) * params.shadowLift : 0;

  // Step 1 & 2: Tone & Vibrance pass
  const toneAdjusted = new Uint8ClampedArray(source.length);
  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    const r = source[idx];
    const g = source[idx + 1];
    const b = source[idx + 2];
    const a = source[idx + 3];

    if (a === 0) {
      toneAdjusted[idx] = r;
      toneAdjusted[idx + 1] = g;
      toneAdjusted[idx + 2] = b;
      toneAdjusted[idx + 3] = 0;
      continue;
    }

    const lum = Math.max(1, 0.299 * r + 0.587 * g + 0.114 * b);
    const stretchedLum = Math.max(0, Math.min(255, ((lum - minLum) / span) * 255));
    const normLum = stretchedLum / 255;

    // Gentle shadow recovery + subtle editorial S-curve
    const curvedNorm =
      normLum +
      darknessBoost * (1 - normLum) * normLum * 2.2 +
      0.04 * Math.sin(normLum * Math.PI * 2) * -1;
    const clampedCurveLum = Math.max(0, Math.min(1, curvedNorm)) * 255;

    const blendedLum = lum + (clampedCurveLum - lum) * params.stretchStrength;
    const lumScale = blendedLum / lum;

    let nr = r * lumScale * params.rGain;
    let ng = g * lumScale * params.gGain;
    let nb = b * lumScale * params.bGain;

    // Vibrance: boost lower-saturation pixels more than already-saturated pixels
    const maxCh = Math.max(nr, ng, nb);
    const minCh = Math.min(nr, ng, nb);
    const sat = maxCh > 0 ? (maxCh - minCh) / maxCh : 0;
    const avg = (nr + ng + nb) / 3;
    const vibFactor = params.vibrance * (1 - sat * 0.75);

    nr = nr + (nr - avg) * vibFactor;
    ng = ng + (ng - avg) * vibFactor;
    nb = nb + (nb - avg) * vibFactor;

    toneAdjusted[idx] = clampByte(nr);
    toneAdjusted[idx + 1] = clampByte(ng);
    toneAdjusted[idx + 2] = clampByte(nb);
    toneAdjusted[idx + 3] = a;
  }

  // Step 3: Fast 3x3 unsharp-mask clarity pass for interior pixels
  if (params.sharpen <= 0 || width < 3 || height < 3) {
    return toneAdjusted;
  }

  const output = new Uint8ClampedArray(toneAdjusted);
  const k = params.sharpen;
  const rowStride = width * 4;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * rowStride + x * 4;
      for (let c = 0; c < 3; c++) {
        const center = toneAdjusted[idx + c];
        const neighborsAvg =
          (toneAdjusted[idx - 4 + c] +
            toneAdjusted[idx + 4 + c] +
            toneAdjusted[idx - rowStride + c] +
            toneAdjusted[idx + rowStride + c]) *
          0.25;
        const sharpened = center + (center - neighborsAvg) * k;
        output[idx + c] = clampByte(sharpened);
      }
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

export async function enhanceImageBytes(
  sourceBytes: Uint8Array,
  mimeType: string,
  preset: EnhancePreset = 'natural'
): Promise<{
  data: Uint8Array;
  mimeType: string;
  blobUrl: string;
  width: number;
  height: number;
}> {
  const safeCopy = new Uint8Array(sourceBytes.byteLength);
  safeCopy.set(sourceBytes);
  const srcBlob = new Blob([safeCopy], { type: mimeType || 'image/jpeg' });
  const srcUrl = URL.createObjectURL(srcBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image for enhancement.'));
      el.src = srcUrl;
    });

    const maxEdge = 3200;
    const scale = Math.min(
      1,
      maxEdge / Math.max(1, img.naturalWidth, img.naturalHeight)
    );
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const enhancedPixels = enhanceRgbaPixels(imageData.data, width, height, preset);
    const outImageData = new ImageData(
      new Uint8ClampedArray(enhancedPixels),
      width,
      height
    );
    ctx.putImageData(outImageData, 0, 0);

    const outMime =
      mimeType === 'image/png' || mimeType === 'image/webp'
        ? mimeType
        : 'image/jpeg';

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode enhanced image.'))),
        outMime,
        0.92
      );
    });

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
 * Returns original bytes untouched if decoding fails or re-encoding does not reduce byte size.
 */
export async function optimizeImageForCloud(
  sourceBytes: Uint8Array,
  mimeType: string,
  options: { maxEdge?: number; quality?: number; minBytesToOptimize?: number } = {}
): Promise<{ data: Uint8Array; mimeType: string; optimized: boolean }> {
  const maxEdge = options.maxEdge ?? 1920;
  const quality = options.quality ?? 0.8;
  const minBytes = options.minBytesToOptimize ?? 220 * 1024;

  if (
    typeof document === 'undefined' ||
    sourceBytes.byteLength < minBytes ||
    mimeType === 'image/gif' ||
    mimeType === 'image/svg+xml'
  ) {
    return { data: sourceBytes, mimeType, optimized: false };
  }

  const safeCopy = new Uint8Array(sourceBytes.byteLength);
  safeCopy.set(sourceBytes);
  const srcBlob = new Blob([safeCopy], { type: mimeType || 'image/jpeg' });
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

    if (!outBlob) {
      return { data: sourceBytes, mimeType, optimized: false };
    }

    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    // Release backing canvas memory immediately on large batches
    canvas.width = 0;
    canvas.height = 0;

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

