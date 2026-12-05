import type { AspectRatio, SlideItem, SlideTransition } from '../types/workspace';
import { parseDateFromFilename } from './exifDate';

export type MagicArrangeMode = 'smart' | 'date' | 'name' | 'rhythm';

export type MagicArrangeBasis =
  | 'exif-date'
  | 'filename-date'
  | 'modified-date'
  | 'filename'
  | 'visual-rhythm';

export interface MagicArrangeOptions {
  mode?: MagicArrangeMode;
  /** When provided with 2+ slide IDs, rearranges only those slides in-place while pinning others. */
  selectedIds?: Set<string> | string[];
  reverse?: boolean;
}

export interface MagicArrangeReport {
  modeUsed: MagicArrangeMode;
  detectedBasis: MagicArrangeBasis;
  arrangedCount: number;
  totalSlides: number;
  openerName: string;
  dateSpanLabel?: string;
  transitionCounts: Record<SlideTransition, number>;
  summary: string;
}

const TRANSITION_POOL: SlideTransition[] = ['dissolve', 'slide', 'zoom', 'fade'];

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Natural alphanumeric filename comparator (`IMG_2.jpg` before `IMG_10.jpg`).
 */
export function naturalCompareFilenames(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

function getAspectScore(slide: SlideItem, targetRatio: AspectRatio): number {
  const w = slide.width || 1200;
  const h = slide.height || 900;
  const ratio = w / h;
  const target = targetRatio === '16:9' ? 16 / 9 : targetRatio === '9:16' ? 9 / 16 : 1;
  return Math.abs(ratio - target);
}

export function resolveSlideTimestamp(slide: SlideItem): {
  timestamp: number;
  source: 'exif-date' | 'filename-date' | 'modified-date';
} | null {
  if (typeof slide.capturedAt === 'number' && Number.isFinite(slide.capturedAt) && slide.capturedAt > 0) {
    return { timestamp: slide.capturedAt, source: 'exif-date' };
  }
  const fromName = parseDateFromFilename(slide.name);
  if (fromName !== null) {
    return { timestamp: fromName, source: 'filename-date' };
  }
  if (
    typeof slide.lastModified === 'number' &&
    Number.isFinite(slide.lastModified) &&
    slide.lastModified > 0
  ) {
    return { timestamp: slide.lastModified, source: 'modified-date' };
  }
  return null;
}

function formatDateSpan(timestamps: number[]): string | undefined {
  if (timestamps.length < 2) return undefined;
  const min = Math.min(...timestamps);
  const max = Math.max(...timestamps);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 60_000) {
    return undefined;
  }
  const fmt = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const startLabel = fmt.format(new Date(min));
  const endLabel = fmt.format(new Date(max));
  return startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`;
}

/**
 * Assigns a balanced variety of non-repeating transition effects:
 * - Strong opener: `zoom`
 * - Calm closer: `fade` (when 2+ slides)
 * - Interior slides: rotates evenly through all 4 transition types without repeating neighbors.
 */
export function assignBalancedTransitions(
  count: number,
  mode: MagicArrangeMode = 'smart'
): SlideTransition[] {
  if (count <= 0) return [];
  if (count === 1) return ['fade'];
  if (count === 2) return ['zoom', 'fade'];

  const palette: SlideTransition[] =
    mode === 'date'
      ? ['dissolve', 'fade', 'slide', 'zoom']
      : mode === 'name'
      ? ['slide', 'dissolve', 'zoom', 'fade']
      : TRANSITION_POOL;

  const usage: Record<SlideTransition, number> = {
    zoom: 1,
    dissolve: 0,
    fade: 1,
    slide: 0,
  };

  const result: SlideTransition[] = new Array(count);
  result[0] = 'zoom';
  result[count - 1] = 'fade';

  for (let i = 1; i < count - 1; i++) {
    const prev = result[i - 1];
    const nextForbidden = i === count - 2 ? result[count - 1] : null;

    // Pick least-used transition that differs from both previous and (for penultimate) final slide
    let chosen = palette[i % palette.length];
    let bestScore = Infinity;

    for (let p = 0; p < palette.length; p++) {
      const candidate = palette[(p + i) % palette.length];
      if (candidate === prev || candidate === nextForbidden) continue;
      const score = usage[candidate] * 10 + p * 0.01;
      if (score < bestScore) {
        bestScore = score;
        chosen = candidate;
      }
    }

    result[i] = chosen;
    usage[chosen] += 1;
  }

  return result;
}

function arrangeByVisualRhythm(slides: SlideItem[], targetRatio: AspectRatio): SlideItem[] {
  const scored = slides.map((slide, idx) => {
    const aspectFit = getAspectScore(slide, targetRatio);
    const pixels = (slide.width || 1000) * (slide.height || 800);
    const luminance = slide.luminance ?? ((idx * 37) % 100) / 100;
    return { slide, aspectFit, pixels, luminance };
  });

  // Strongest aspect-ratio fit first, then resolution descending
  const pool = [...scored].sort((a, b) => {
    const diff = a.aspectFit - b.aspectFit;
    if (Math.abs(diff) > 0.15) return diff;
    return b.pixels - a.pixels;
  });

  const ordered: typeof scored = [];
  ordered.push(pool.shift()!);

  while (pool.length > 0) {
    const prev = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i];
      const lumContrast = Math.abs(candidate.luminance - prev.luminance);
      const fitBonus = 1 / (1 + candidate.aspectFit);
      const score = lumContrast * 0.65 + fitBonus * 0.35;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    ordered.push(pool.splice(bestIdx, 1)[0]);
  }

  return ordered.map((e) => e.slide);
}

function hasMeaningfulDateSpread(slides: SlideItem[]): {
  hasDates: boolean;
  hasExplicitCaptureDates: boolean;
  primarySource: 'exif-date' | 'filename-date' | 'modified-date';
  timestamps: number[];
} {
  const resolved = slides.map((s) => resolveSlideTimestamp(s));
  const explicitCount = resolved.filter(
    (r) => r && (r.source === 'exif-date' || r.source === 'filename-date')
  ).length;
  const exifCount = resolved.filter((r) => r?.source === 'exif-date').length;
  const allTimestamps = resolved.filter((r): r is NonNullable<typeof r> => r !== null).map((r) => r.timestamp);

  if (allTimestamps.length < 2) {
    return {
      hasDates: false,
      hasExplicitCaptureDates: false,
      primarySource: 'modified-date',
      timestamps: allTimestamps,
    };
  }

  const spreadMs = Math.max(...allTimestamps) - Math.min(...allTimestamps);
  // Ignore artificial sub-2-second spread from batch unzip timestamps
  const distinctSpread = spreadMs >= 2000;
  const hasExplicitCaptureDates = explicitCount >= Math.ceil(slides.length * 0.5) && distinctSpread;

  const primarySource: 'exif-date' | 'filename-date' | 'modified-date' =
    exifCount > 0
      ? 'exif-date'
      : explicitCount > 0
      ? 'filename-date'
      : 'modified-date';

  return {
    hasDates: distinctSpread,
    hasExplicitCaptureDates,
    primarySource,
    timestamps: allTimestamps,
  };
}

function hasNumberedSequence(slides: SlideItem[]): boolean {
  if (slides.length < 3) return false;
  let numbered = 0;
  for (const s of slides) {
    if (/\d+/.test(s.name)) numbered += 1;
  }
  return numbered >= Math.ceil(slides.length * 0.7);
}

function arrangeSubset(
  subset: SlideItem[],
  targetRatio: AspectRatio,
  mode: MagicArrangeMode,
  reverse: boolean
): {
  ordered: SlideItem[];
  basis: MagicArrangeBasis;
  dateSpanLabel?: string;
} {
  if (subset.length <= 1) {
    return { ordered: [...subset], basis: 'visual-rhythm' };
  }

  const dateInfo = hasMeaningfulDateSpread(subset);

  let ordered: SlideItem[];
  let basis: MagicArrangeBasis;

  if (mode === 'date') {
    ordered = [...subset].sort((a, b) => {
      const ta = resolveSlideTimestamp(a)?.timestamp ?? Number.MAX_SAFE_INTEGER;
      const tb = resolveSlideTimestamp(b)?.timestamp ?? Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return naturalCompareFilenames(a.name, b.name);
    });
    basis = dateInfo.hasDates ? dateInfo.primarySource : 'filename';
  } else if (mode === 'name') {
    ordered = [...subset].sort((a, b) => {
      const cmp = naturalCompareFilenames(a.name, b.name);
      if (cmp !== 0) return cmp;
      return (a.folderPath || '').localeCompare(b.folderPath || '');
    });
    basis = 'filename';
  } else if (mode === 'rhythm') {
    ordered = arrangeByVisualRhythm(subset, targetRatio);
    basis = 'visual-rhythm';
  } else {
    // 'smart': Prefer EXIF / filename capture dates if present, then numbered sequences,
    // otherwise editorial visual rhythm (aspect-fit opener + luminance contrast flow).
    if (dateInfo.hasExplicitCaptureDates) {
      ordered = [...subset].sort((a, b) => {
        const ta = resolveSlideTimestamp(a)?.timestamp ?? Number.MAX_SAFE_INTEGER;
        const tb = resolveSlideTimestamp(b)?.timestamp ?? Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        return naturalCompareFilenames(a.name, b.name);
      });
      basis = dateInfo.primarySource;
    } else if (hasNumberedSequence(subset)) {
      ordered = [...subset].sort((a, b) => naturalCompareFilenames(a.name, b.name));
      basis = 'filename';
    } else {
      ordered = arrangeByVisualRhythm(subset, targetRatio);
      basis = 'visual-rhythm';
    }
  }

  if (reverse) {
    ordered.reverse();
  }

  const dateSpanLabel =
    basis === 'exif-date' || basis === 'filename-date' || basis === 'modified-date'
      ? formatDateSpan(dateInfo.timestamps)
      : undefined;

  return { ordered, basis, dateSpanLabel };
}

/**
 * Analyzes selected (or all) slides, chooses a coherent sequence order based on metadata dates,
 * natural filenames, or visual rhythm, applies balanced non-repeating transitions & pacing,
 * and returns both the arranged slides and an explanation report.
 */
export function analyzeAndArrangeSlides(
  slides: SlideItem[],
  targetRatio: AspectRatio,
  options: MagicArrangeOptions = {}
): { slides: SlideItem[]; report: MagicArrangeReport } {
  const mode: MagicArrangeMode = options.mode ?? 'smart';
  const reverse = Boolean(options.reverse);

  if (slides.length === 0) {
    return {
      slides: [],
      report: {
        modeUsed: mode,
        detectedBasis: 'visual-rhythm',
        arrangedCount: 0,
        totalSlides: 0,
        openerName: '',
        transitionCounts: { zoom: 0, dissolve: 0, fade: 0, slide: 0 },
        summary: 'Add slides to run Magic Arrange.',
      },
    };
  }

  const selectedSet =
    options.selectedIds instanceof Set
      ? options.selectedIds
      : Array.isArray(options.selectedIds)
      ? new Set(options.selectedIds)
      : null;

  const matchingIndices: number[] = [];
  if (selectedSet && selectedSet.size >= 2) {
    slides.forEach((s, i) => {
      if (selectedSet.has(s.id)) matchingIndices.push(i);
    });
  }

  const isPartial = matchingIndices.length >= 2 && matchingIndices.length < slides.length;
  const targetSubset = isPartial ? matchingIndices.map((i) => slides[i]) : [...slides];

  const { ordered, basis, dateSpanLabel } = arrangeSubset(
    targetSubset,
    targetRatio,
    mode,
    reverse
  );

  const transitions = assignBalancedTransitions(ordered.length, mode);
  const styledSubset: SlideItem[] = ordered.map((slide, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === ordered.length - 1;
    const duration =
      ordered.length === 1
        ? 4.5
        : isFirst
        ? 4.5
        : isLast
        ? 5.0
        : idx % 2 === 0
        ? 3.5
        : 4.0;
    return {
      ...slide,
      duration,
      transition: transitions[idx],
    };
  });

  const finalSlides = [...slides];
  if (isPartial) {
    matchingIndices.forEach((slotIdx, k) => {
      finalSlides[slotIdx] = styledSubset[k];
    });
  } else {
    styledSubset.forEach((s, i) => {
      finalSlides[i] = s;
    });
  }

  const transitionCounts: Record<SlideTransition, number> = {
    zoom: 0,
    dissolve: 0,
    fade: 0,
    slide: 0,
  };
  for (const s of styledSubset) {
    transitionCounts[s.transition] += 1;
  }

  const basisLabel: Record<MagicArrangeBasis, string> = {
    'exif-date': 'EXIF capture date',
    'filename-date': 'filename date stamps',
    'modified-date': 'file modified timestamps',
    filename: 'natural file name order',
    'visual-rhythm': `${targetRatio} framing & brightness contrast rhythm`,
  };

  const scopeLabel = isPartial
    ? `${styledSubset.length} selected slides`
    : `all ${styledSubset.length} slides`;
  const spanSuffix = dateSpanLabel ? ` (${dateSpanLabel})` : '';
  const summary = `Sequenced ${scopeLabel} by ${basisLabel[basis]}${spanSuffix} with balanced transitions and a calm fade outro.`;

  return {
    slides: finalSlides,
    report: {
      modeUsed: mode,
      detectedBasis: basis,
      arrangedCount: styledSubset.length,
      totalSlides: slides.length,
      openerName: styledSubset[0]?.name ?? '',
      dateSpanLabel,
      transitionCounts,
      summary,
    },
  };
}

/**
 * Convenience wrapper returning the arranged slide list directly.
 */
export function magicArrangeSlides(
  slides: SlideItem[],
  targetRatio: AspectRatio,
  options: MagicArrangeOptions = {}
): SlideItem[] {
  return analyzeAndArrangeSlides(slides, targetRatio, options).slides;
}

export function computeTotalSlideshowDuration(slides: SlideItem[]): number {
  return slides.reduce((sum, s) => sum + Math.max(0.5, s.duration), 0);
}

export function formatDurationClock(seconds: number): string {
  const clamped = Math.max(0, Math.round(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
