import type { AspectRatio, AudioTrack, SlideItem } from '../types/workspace';

export interface VideoExportOptions {
  slides: SlideItem[];
  aspectRatio: AspectRatio;
  audioTrack: AudioTrack | null;
  musicVolume?: number;
  fitMode?: 'cover' | 'contain';
  onProgress?: (percent: number, label: string) => void;
}

export interface VideoExportResult {
  blob: Blob;
  mimeType: string;
  extension: string;
}

function getCanvasDimensions(ratio: AspectRatio): { width: number; height: number } {
  if (ratio === '9:16') return { width: 720, height: 1280 };
  if (ratio === '1:1') return { width: 1080, height: 1080 };
  return { width: 1280, height: 720 };
}

export function getSupportedVideoFormats(): Array<{
  label: string;
  mimeType: string;
  extension: string;
}> {
  if (typeof MediaRecorder === 'undefined') return [];
  const candidates = [
    { label: 'MP4 (H.264)', mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
    { label: 'MP4 Video', mimeType: 'video/mp4', extension: 'mp4' },
    { label: 'WebM (VP9)', mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { label: 'WebM (VP8)', mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { label: 'WebM Standard', mimeType: 'video/webm', extension: 'webm' },
  ];
  return candidates.filter((c) => MediaRecorder.isTypeSupported(c.mimeType));
}

function pickSupportedVideoMime(): { mimeType: string; extension: string } | null {
  const list = getSupportedVideoFormats();
  return list.length > 0 ? list[0] : null;
}

export function canExportVideoInBrowser(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    'captureStream' in HTMLCanvasElement.prototype &&
    pickSupportedVideoMime() !== null
  );
}

function loadSlideImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load slide image for export.'));
    img.src = url;
  });
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasW: number,
  canvasH: number,
  scale = 1,
  offsetX = 0,
  alpha = 1,
  fitMode: 'cover' | 'contain' = 'cover'
) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const canvasRatio = canvasW / canvasH;

  let drawW: number;
  let drawH: number;
  if (fitMode === 'contain') {
    if (imgRatio > canvasRatio) {
      drawW = canvasW * scale;
      drawH = drawW / imgRatio;
    } else {
      drawH = canvasH * scale;
      drawW = drawH * imgRatio;
    }
  } else if (imgRatio > canvasRatio) {
    drawH = canvasH * scale;
    drawW = drawH * imgRatio;
  } else {
    drawW = canvasW * scale;
    drawH = drawW / imgRatio;
  }

  const dx = (canvasW - drawW) / 2 + offsetX;
  const dy = (canvasH - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();
}

export async function exportSlideshowVideo(
  options: VideoExportOptions
): Promise<VideoExportResult> {
  const supported = pickSupportedVideoMime();
  if (!supported) {
    throw new Error(
      'This browser does not support MediaRecorder video encoding. You can still preview fullscreen or download your original images.'
    );
  }

  if (options.slides.length === 0) {
    throw new Error('Add at least one slide before exporting video.');
  }

  const { width, height } = getCanvasDimensions(options.aspectRatio);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context.');
  }

  options.onProgress?.(5, 'Preparing slide images...');
  const images = await Promise.all(options.slides.map((s) => loadSlideImage(s.url)));

  const fps = 30;
  const canvasStream = canvas.captureStream(fps);
  const combinedStream = new MediaStream(canvasStream.getVideoTracks());

  let audioEl: HTMLAudioElement | null = null;
  let audioCtx: AudioContext | null = null;

  if (options.audioTrack) {
    try {
      audioEl = new Audio(options.audioTrack.url);
      audioEl.loop = true;
      audioEl.crossOrigin = 'anonymous';
      audioCtx = new AudioContext();
      const source = audioCtx.createMediaElementSource(audioEl);
      const gainNode = audioCtx.createGain();
      gainNode.gain.value = options.musicVolume ?? 0.8;
      const dest = audioCtx.createMediaStreamDestination();
      source.connect(gainNode);
      gainNode.connect(dest);
      gainNode.connect(audioCtx.destination);
      dest.stream.getAudioTracks().forEach((track) => combinedStream.addTrack(track));
      await audioEl.play();
    } catch {
      if (audioCtx) {
        await audioCtx.close().catch(() => {});
        audioCtx = null;
      }
      audioEl = null;
    }
  }

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(combinedStream, {
    mimeType: supported.mimeType,
    videoBitsPerSecond: 4_500_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  const totalDurationSec = options.slides.reduce((sum, s) => sum + s.duration, 0);
  const transitionSec = 0.65;

  const stopPromise = new Promise<VideoExportResult>((resolve, reject) => {
    recorder.onstop = () => {
      if (audioEl) {
        audioEl.pause();
        audioEl.src = '';
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
      }
      const blob = new Blob(chunks, { type: supported.mimeType });
      resolve({
        blob,
        mimeType: supported.mimeType,
        extension: supported.extension,
      });
    };
    recorder.onerror = () => reject(new Error('Video recording failed in browser encoder.'));
  });

  recorder.start(250);
  const startPerf = performance.now();

  await new Promise<void>((resolve) => {
    const renderFrame = () => {
      const elapsedSec = (performance.now() - startPerf) / 1000;
      if (elapsedSec >= totalDurationSec) {
        resolve();
        return;
      }

      // Determine active slide and progress within slide
      let acc = 0;
      let slideIdx = 0;
      let localElapsed = 0;
      for (let i = 0; i < options.slides.length; i++) {
        const d = options.slides[i].duration;
        if (elapsedSec < acc + d || i === options.slides.length - 1) {
          slideIdx = i;
          localElapsed = elapsedSec - acc;
          break;
        }
        acc += d;
      }

      const slide = options.slides[slideIdx];
      const img = images[slideIdx];
      const prevImg = slideIdx > 0 ? images[slideIdx - 1] : null;
      const slideProgress = Math.min(1, localElapsed / Math.max(0.5, slide.duration));
      const transProgress = Math.min(1, localElapsed / transitionSec);

      ctx.fillStyle = '#181715';
      ctx.fillRect(0, 0, width, height);

      const fitMode = options.fitMode ?? 'cover';

      if (slide.transition === 'zoom') {
        const scale = 1 + slideProgress * 0.08;
        if (prevImg && transProgress < 1) {
          drawCoverImage(ctx, prevImg, width, height, 1.04, 0, 1 - transProgress, fitMode);
        }
        drawCoverImage(ctx, img, width, height, scale, 0, transProgress, fitMode);
      } else if (slide.transition === 'slide') {
        if (prevImg && transProgress < 1) {
          drawCoverImage(ctx, prevImg, width, height, 1, -width * transProgress * 0.3, 1 - transProgress, fitMode);
        }
        const offsetX = width * (1 - transProgress) * 0.25;
        drawCoverImage(ctx, img, width, height, 1, offsetX, transProgress, fitMode);
      } else if (slide.transition === 'dissolve') {
        if (prevImg && transProgress < 1) {
          drawCoverImage(ctx, prevImg, width, height, 1, 0, 1, fitMode);
        }
        drawCoverImage(ctx, img, width, height, 1, 0, transProgress, fitMode);
      } else {
        // fade
        if (prevImg && transProgress < 0.5) {
          drawCoverImage(ctx, prevImg, width, height, 1, 0, 1 - transProgress * 2, fitMode);
        } else {
          const fadeIn = prevImg ? (transProgress - 0.5) * 2 : transProgress;
          drawCoverImage(ctx, img, width, height, 1, 0, Math.min(1, fadeIn), fitMode);
        }
      }

      const pct = Math.min(96, Math.round((elapsedSec / totalDurationSec) * 90) + 6);
      options.onProgress?.(
        pct,
        `Rendering slide ${slideIdx + 1} of ${options.slides.length}...`
      );

      requestAnimationFrame(renderFrame);
    };

    requestAnimationFrame(renderFrame);
  });

  options.onProgress?.(98, 'Finalizing video file...');
  recorder.stop();
  return stopPromise;
}
