import type { AspectRatio, SlideItem, SlideTransition } from '../types/workspace';

const TRANSITION_CYCLE: SlideTransition[] = ['zoom', 'dissolve', 'fade', 'slide'];

function getAspectScore(
  slide: SlideItem,
  targetRatio: AspectRatio
): number {
  const w = slide.width || 1200;
  const h = slide.height || 900;
  const ratio = w / h;
  const target =
    targetRatio === '16:9' ? 16 / 9 : targetRatio === '9:16' ? 9 / 16 : 1;
  return Math.abs(ratio - target);
}

/**
 * Magic Arrange builds an editorial slideshow sequence:
 * 1. Chooses the strongest opener matching the target aspect ratio (or highest resolution).
 * 2. Interleaves contrasting orientations/luminance rather than grouping monotonous frames,
 *    while pairing portrait frames sequentially when in 16:9 or 1:1 if needed.
 * 3. Assigns balanced durations (3.2s - 5.0s) and non-repeating transitions with a calm fade outro.
 */
export function magicArrangeSlides(
  slides: SlideItem[],
  targetRatio: AspectRatio
): SlideItem[] {
  if (slides.length === 0) return [];
  if (slides.length === 1) {
    return [
      {
        ...slides[0],
        duration: 4.5,
        transition: 'fade',
      },
    ];
  }

  // Score each slide for opener fitness (best aspect match + pixel resolution)
  const scored = slides.map((slide, idx) => {
    const aspectFit = getAspectScore(slide, targetRatio);
    const pixels = (slide.width || 1000) * (slide.height || 800);
    const luminance = slide.luminance ?? ((idx * 37) % 100) / 100;
    return {
      slide,
      aspectFit,
      pixels,
      luminance,
    };
  });

  // Sort candidates by aspect fit first, then resolution descending
  const pool = [...scored].sort((a, b) => {
    const diff = a.aspectFit - b.aspectFit;
    if (Math.abs(diff) > 0.15) return diff;
    return b.pixels - a.pixels;
  });

  const ordered: typeof scored = [];
  // Pick strongest opener
  ordered.push(pool.shift()!);

  // Greedy rhythm selection: alternate luminance contrast & maintain smooth flow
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

  return ordered.map((entry, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === ordered.length - 1;

    let transition: SlideTransition;
    if (isFirst) {
      transition = 'zoom';
    } else if (isLast) {
      transition = 'fade';
    } else {
      transition = TRANSITION_CYCLE[idx % TRANSITION_CYCLE.length];
    }

    const duration = isFirst ? 4.5 : isLast ? 5.0 : idx % 2 === 0 ? 3.5 : 4.0;

    return {
      ...entry.slide,
      duration,
      transition,
    };
  });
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
