/**
 * Pure client-side macro focus & salience depth-map estimator.
 * Separates sharp, vivid foreground subjects (such as macro flowers)
 * from soft, low-frequency bokeh backgrounds with zero ML model downloads.
 */

export interface DepthMapResult {
  width: number;
  height: number;
  /** Grayscale depth values 0 (far background) .. 255 (near foreground). */
  data: Uint8ClampedArray;
  /** Average depth in the central 40% box (0..1). */
  centerDepth: number;
  /** Average depth in the outer border ring (0..1). */
  borderDepth: number;
  /** Estimated subject-to-background separation score (0..1). */
  separation: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Fast O(N) separable horizontal + vertical box blur on a Float32Array. */
function separableBoxBlur(
  src: Float32Array,
  width: number,
  height: number,
  radius: number
): Float32Array {
  if (radius <= 0 || width <= 1 || height <= 1) {
    return new Float32Array(src);
  }
  const r = Math.min(radius, Math.max(width, height));
  const tmp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);
  const win = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const cx = k < 0 ? 0 : k >= width ? width - 1 : k;
      sum += src[row + cx];
    }
    tmp[row] = sum / win;
    for (let x = 1; x < width; x++) {
      const addX = x + r >= width ? width - 1 : x + r;
      const remX = x - r - 1 < 0 ? 0 : x - r - 1;
      sum += src[row + addX] - src[row + remX];
      tmp[row + x] = sum / win;
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const cy = k < 0 ? 0 : k >= height ? height - 1 : k;
      sum += tmp[cy * width + x];
    }
    dst[x] = sum / win;
    for (let y = 1; y < height; y++) {
      const addY = y + r >= height ? height - 1 : y + r;
      const remY = y - r - 1 < 0 ? 0 : y - r - 1;
      sum += tmp[addY * width + x] - tmp[remY * width + x];
      dst[y * width + x] = sum / win;
    }
  }

  return dst;
}

/**
 * Computes a smooth, edge-aware pseudo-depth map from downsampled RGBA pixels
 * (recommended size: ~96..160px on the longest edge for <15ms runtime).
 */
export function computeFocusDepthMap(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): DepthMapResult {
  const count = width * height;
  if (width <= 2 || height <= 2 || rgba.length < count * 4) {
    return {
      width,
      height,
      data: new Uint8ClampedArray(count).fill(128),
      centerDepth: 0.5,
      borderDepth: 0.5,
      separation: 0,
    };
  }

  const luma = new Float32Array(count);
  const sat = new Float32Array(count);
  const labR = new Float32Array(count);
  const labG = new Float32Array(count);
  const labB = new Float32Array(count);

  // Average border color for color-contrast salience (great for flowers against green/dark bokeh)
  let bR = 0;
  let bG = 0;
  let bB = 0;
  let bCount = 0;
  const marginX = Math.max(1, Math.floor(width * 0.1));
  const marginY = Math.max(1, Math.floor(height * 0.1));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const o = i * 4;
      const r = rgba[o] / 255;
      const g = rgba[o + 1] / 255;
      const b = rgba[o + 2] / 255;
      luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      sat[i] = mx > 0.02 ? (mx - mn) / mx : 0;
      labR[i] = r;
      labG[i] = g;
      labB[i] = b;

      if (x < marginX || x >= width - marginX || y < marginY || y >= height - marginY) {
        bR += r;
        bG += g;
        bB += b;
        bCount++;
      }
    }
  }

  if (bCount > 0) {
    bR /= bCount;
    bG /= bCount;
    bB /= bCount;
  }

  // Local high-frequency sharpness (Sobel gradient + Laplacian response)
  const focus = new Float32Array(count);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const tl = luma[i - width - 1];
      const tc = luma[i - width];
      const tr = luma[i - width + 1];
      const ml = luma[i - 1];
      const mc = luma[i];
      const mr = luma[i + 1];
      const bl = luma[i + width - 1];
      const bc = luma[i + width];
      const br = luma[i + width + 1];

      const gx = tr + 2 * mr + br - (tl + 2 * ml + bl);
      const gy = bl + 2 * bc + br - (tl + 2 * tc + tr);
      const grad = Math.sqrt(gx * gx + gy * gy);
      const lap = Math.abs(4 * mc - tc - bc - ml - mr);
      focus[i] = Math.min(1.5, grad * 0.55 + lap * 1.15);
    }
  }

  // Spread focus energy across petals/subject interiors (box blur approximates Gaussian)
  const rSmall = Math.max(2, Math.round(Math.min(width, height) * 0.05));
  const rLarge = Math.max(4, Math.round(Math.min(width, height) * 0.11));
  const focusFine = separableBoxBlur(focus, width, height, rSmall);
  const focusBroad = separableBoxBlur(focusFine, width, height, rLarge);

  // Normalize focus energy cleanly
  let maxFocus = 0.001;
  for (let i = 0; i < count; i++) {
    const v = focusFine[i] * 0.55 + focusBroad[i] * 0.45;
    if (v > maxFocus) maxFocus = v;
  }

  // Combine focus sharpness (56%), border-color salience (24%), saturation (10%), gentle radial prior (10%)
  const combined = new Float32Array(count);
  const invW = 2 / Math.max(1, width - 1);
  const invH = 2 / Math.max(1, height - 1);
  let maxColorPop = 0;
  let maxSat = 0;
  for (let y = 0; y < height; y++) {
    const ny = y * invH - 1;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const nx = x * invW - 1;
      const distSq = nx * nx + ny * ny;
      const radial = Math.exp(-distSq * 0.65);

      const dr = labR[i] - bR;
      const dg = labG[i] - bG;
      const db = labB[i] - bB;
      const colorPop = Math.min(1, Math.sqrt(dr * dr + dg * dg + db * db) * 1.35);
      if (colorPop > maxColorPop) maxColorPop = colorPop;
      if (sat[i] > maxSat) maxSat = sat[i];

      const sharp = Math.min(1, (focusFine[i] * 0.55 + focusBroad[i] * 0.45) / maxFocus);
      combined[i] = sharp * 0.56 + colorPop * 0.24 + sat[i] * 0.1 + radial * 0.1;
    }
  }

  // Uniform solid-color frame: avoid imposing an artificial radial bulge
  if (maxFocus <= 0.0011 && maxColorPop < 1e-3 && maxSat < 1e-3) {
    return {
      width,
      height,
      data: new Uint8ClampedArray(count).fill(128),
      centerDepth: 0.5,
      borderDepth: 0.5,
      separation: 0,
    };
  }

  // Smooth twice to eliminate harsh tearing artifacts during parallax warp
  const smoothR = Math.max(2, Math.round(Math.min(width, height) * 0.055));
  const pass1 = separableBoxBlur(combined, width, height, smoothR);
  const smoothed = separableBoxBlur(pass1, width, height, Math.max(2, Math.round(smoothR * 0.7)));

  // Percentile contrast stretch (p6 .. p97) for vivid yet artifact-free 0..255 depth range
  const hist = new Uint32Array(256);
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < count; i++) {
    if (smoothed[i] < minV) minV = smoothed[i];
    if (smoothed[i] > maxV) maxV = smoothed[i];
  }
  const span = maxV - minV;
  const out = new Uint8ClampedArray(count);
  if (span < 1e-4) {
    out.fill(128);
    return { width, height, data: out, centerDepth: 0.5, borderDepth: 0.5, separation: 0 };
  }

  for (let i = 0; i < count; i++) {
    const bin = Math.min(255, Math.max(0, Math.floor(((smoothed[i] - minV) / span) * 255)));
    hist[bin]++;
  }
  const lowTarget = Math.floor(count * 0.06);
  const highTarget = Math.floor(count * 0.97);
  let acc = 0;
  let loBin = 0;
  let hiBin = 255;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= lowTarget) {
      loBin = b;
      break;
    }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= highTarget) {
      hiBin = b;
      break;
    }
  }
  const loVal = minV + (loBin / 255) * span;
  const hiVal = Math.max(loVal + 1e-4, minV + (hiBin / 255) * span);

  let cSum = 0;
  let cCnt = 0;
  let eSum = 0;
  let eCnt = 0;
  const cX0 = Math.floor(width * 0.3);
  const cX1 = Math.ceil(width * 0.7);
  const cY0 = Math.floor(height * 0.3);
  const cY1 = Math.ceil(height * 0.7);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Gentle S-curve lifts foreground petals slightly away from bokeh plane
      const t = clamp01((smoothed[i] - loVal) / (hiVal - loVal));
      const shaped = t * t * (3 - 2 * t);
      out[i] = Math.round(shaped * 255);

      if (x >= cX0 && x < cX1 && y >= cY0 && y < cY1) {
        cSum += shaped;
        cCnt++;
      } else if (x < marginX || x >= width - marginX || y < marginY || y >= height - marginY) {
        eSum += shaped;
        eCnt++;
      }
    }
  }

  const centerDepth = cCnt > 0 ? cSum / cCnt : 0.5;
  const borderDepth = eCnt > 0 ? eSum / eCnt : 0.5;
  const separation = clamp01(Math.abs(centerDepth - borderDepth) * 1.4);

  return { width, height, data: out, centerDepth, borderDepth, separation };
}

/**
 * Converts a grayscale depth buffer into a warm editorial obsidian-to-gold-to-ivory
 * RGBA heatmap for the "Peek Depth Map" visualization toggle.
 */
export function buildDepthHeatmapRgba(depth: Uint8ClampedArray): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(depth.length * 4);
  for (let i = 0; i < depth.length; i++) {
    const t = depth[i] / 255;
    let r: number;
    let g: number;
    let b: number;
    if (t < 0.5) {
      const u = t * 2;
      // Deep slate-charcoal (#16171C) -> antique brass (#8C6B32)
      r = 22 + (140 - 22) * u;
      g = 23 + (107 - 23) * u;
      b = 28 + (50 - 28) * u;
    } else {
      const u = (t - 0.5) * 2;
      // Antique brass (#8C6B32) -> luminous warm ivory (#FAF3E0)
      r = 140 + (250 - 140) * u;
      g = 107 + (243 - 107) * u;
      b = 50 + (224 - 50) * u;
    }
    const o = i * 4;
    rgba[o] = Math.round(r);
    rgba[o + 1] = Math.round(g);
    rgba[o + 2] = Math.round(b);
    rgba[o + 3] = 255;
  }
  return rgba;
}
