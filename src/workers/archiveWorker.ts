import * as Comlink from 'comlink';
import JSZip from 'jszip';
import type { ArchiveSecurityReport, ArchiveSecurityWarning } from '../types/workspace';
import {
  DECOMPRESSION_BOMB_MIN_BYTES,
  DECOMPRESSION_BOMB_RATIO,
  detectMediaCategory,
  getFileExtension,
  getMimeType,
  HARD_ARCHIVE_LIMIT_BYTES,
  MAX_ENTRY_COUNT_LIMIT,
  sanitizeArchivePath,
  validateArchiveLimits,
} from '../utils/archiveSecurity';
import { extractExifCaptureTimestamp } from '../utils/exifDate';

export type ArchiveWorkerPhase =
  | 'reading'
  | 'validating'
  | 'extracting'
  | 'thumbnails'
  | 'packing'
  | 'complete';

export interface ArchiveProgressEvent {
  jobId: string;
  phase: ArchiveWorkerPhase;
  percent: number;
  processedFiles: number;
  totalFiles: number;
  currentFile: string;
  thumbnailsGenerated?: number;
  totalThumbnails?: number;
  bytesProcessed?: number;
  totalBytes?: number;
}

export interface ThumbnailOptions {
  maxEdge?: number;
  quality?: number;
}

export interface WorkerThumbnailResult {
  buffer: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
  luminance: number;
  thumbWidth: number;
  thumbHeight: number;
}

export interface ExtractArchiveOptions {
  jobId: string;
  generateThumbnails?: boolean;
  thumbnailMaxEdge?: number;
  thumbnailQuality?: number;
  thumbnailConcurrency?: number;
}

export interface ExtractedWorkerEntry {
  path: string;
  data: ArrayBuffer;
  size: number;
  compressedSize: number;
  lastModified: number;
  capturedAt?: number;
  thumbnailData?: ArrayBuffer;
  thumbnailMimeType?: string;
  width?: number;
  height?: number;
  luminance?: number;
}

export interface WorkerExtractResult {
  entries: ExtractedWorkerEntry[];
  folders: string[];
  report: ArchiveSecurityReport;
  thumbnailsGenerated: number;
}

export interface PackWorkerEntry {
  path: string;
  data: ArrayBuffer;
}

const cancelledJobs = new Set<string>();

function isJobCancelled(jobId: string): boolean {
  return cancelledJobs.has(jobId);
}

function canGenerateOffscreenThumbnail(name: string, mimeType: string): boolean {
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    return false;
  }
  if (detectMediaCategory(name) !== 'image') return false;
  const ext = getFileExtension(name);
  // Keep vector SVGs crisp and preserve GIF frames without rasterizing thumbnails
  if (ext === 'svg' || ext === 'gif' || mimeType === 'image/svg+xml' || mimeType === 'image/gif') {
    return false;
  }
  return true;
}

function estimateLuminance(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number): number {
  try {
    const sampleW = Math.min(w, 24);
    const sampleH = Math.min(h, 24);
    const stepX = Math.max(1, Math.floor(w / sampleW));
    const stepY = Math.max(1, Math.floor(h / sampleH));
    const data = ctx.getImageData(0, 0, w, h).data;
    let total = 0;
    let count = 0;
    for (let y = 0; y < h; y += stepY) {
      const row = y * w * 4;
      for (let x = 0; x < w; x += stepX) {
        const idx = row + x * 4;
        if (data[idx + 3] < 16) continue;
        total += (0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]) / 255;
        count += 1;
      }
    }
    return count > 0 ? Number((total / count).toFixed(3)) : 0.5;
  } catch {
    return 0.5;
  }
}

async function createThumbnailOffscreen(
  sourceBytes: Uint8Array,
  mimeType: string,
  options: ThumbnailOptions = {}
): Promise<WorkerThumbnailResult | null> {
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    return null;
  }
  const maxEdge = options.maxEdge ?? 320;
  const quality = options.quality ?? 0.78;

  const blobPart =
    sourceBytes.buffer instanceof ArrayBuffer &&
    sourceBytes.byteOffset === 0 &&
    sourceBytes.byteLength === sourceBytes.buffer.byteLength
      ? sourceBytes.buffer
      : sourceBytes.slice().buffer;

  const srcBlob = new Blob([blobPart], { type: mimeType || 'image/jpeg' });
  const bitmap = await createImageBitmap(srcBlob);
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    const scale = Math.min(1, maxEdge / Math.max(1, width, height));
    const thumbWidth = Math.max(1, Math.round(width * scale));
    const thumbHeight = Math.max(1, Math.round(height * scale));

    const canvas = new OffscreenCanvas(thumbWidth, thumbHeight);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(bitmap, 0, 0, thumbWidth, thumbHeight);
    const luminance = estimateLuminance(ctx, thumbWidth, thumbHeight);

    const targetMime =
      mimeType === 'image/png' || mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';

    let outBlob: Blob;
    try {
      outBlob = await canvas.convertToBlob({ type: targetMime, quality });
    } catch {
      outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    }

    canvas.width = 0;
    canvas.height = 0;

    const outBuffer = await outBlob.arrayBuffer();
    return {
      buffer: outBuffer,
      mimeType: outBlob.type || targetMime,
      width,
      height,
      luminance,
      thumbWidth,
      thumbHeight,
    };
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}

function getZipInternalSizes(entry: JSZip.JSZipObject): {
  compressedSize: number;
  uncompressedSize: number;
} {
  // JSZip stores raw zip central-directory sizes on `_data` when loaded from standard ZIPs
  const internal = (entry as unknown as {
    _data?: { compressedSize?: number; uncompressedSize?: number };
  })._data;
  return {
    compressedSize:
      typeof internal?.compressedSize === 'number' && internal.compressedSize >= 0
        ? internal.compressedSize
        : 0,
    uncompressedSize:
      typeof internal?.uncompressedSize === 'number' && internal.uncompressedSize >= 0
        ? internal.uncompressedSize
        : 0,
  };
}

function createThrottledEmitter(
  emit: ((evt: ArchiveProgressEvent) => void) | undefined,
  minIntervalMs = 100
): (evt: ArchiveProgressEvent, force?: boolean) => void {
  if (!emit) return () => {};
  let lastAt = -Infinity;
  let lastPhase = '';
  return (evt, force = false) => {
    const now = performance.now();
    if (force || evt.phase !== lastPhase || evt.percent >= 100 || now - lastAt >= minIntervalMs) {
      lastAt = now;
      lastPhase = evt.phase;
      emit(evt);
    }
  };
}

async function runSmallPool(
  count: number,
  concurrency: number,
  workerFn: (index: number) => Promise<void>
): Promise<void> {
  if (count <= 0) return;
  const max = Math.max(1, Math.min(concurrency, count));
  let cursor = 0;
  const lanes = Array.from({ length: max }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= count) return;
      await workerFn(idx);
    }
  });
  await Promise.all(lanes);
}

const archiveWorkerApi = {
  async extractArchive(
    buffer: ArrayBuffer,
    options: ExtractArchiveOptions,
    onProgress?: (evt: ArchiveProgressEvent) => void
  ): Promise<WorkerExtractResult> {
    const {
      jobId,
      generateThumbnails = true,
      thumbnailMaxEdge = 320,
      thumbnailQuality = 0.78,
      thumbnailConcurrency = 2,
    } = options;

    cancelledJobs.delete(jobId);
    const emit = createThrottledEmitter(onProgress, 90);

    try {
      if (buffer.byteLength === 0) {
        throw new Error('The selected ZIP file is empty (0 bytes).');
      }

      emit(
        {
          jobId,
          phase: 'validating',
          percent: 6,
          processedFiles: 0,
          totalFiles: 0,
          currentFile: 'Reading archive central directory...',
          bytesProcessed: 0,
          totalBytes: buffer.byteLength,
        },
        true
      );

      const zip = await JSZip.loadAsync(buffer);
      if (isJobCancelled(jobId)) {
        throw new Error('Archive extraction was cancelled.');
      }

      const rawEntries = Object.values(zip.files);
      if (rawEntries.length > MAX_ENTRY_COUNT_LIMIT) {
        throw new Error(
          `Archive exceeds the safe limit of ${MAX_ENTRY_COUNT_LIMIT.toLocaleString()} entries.`
        );
      }

      const folderSet = new Set<string>();
      const blockedEntries: string[] = [];
      const extraWarnings: ArchiveSecurityWarning[] = [];
      const sizeInfoList: Array<{
        path: string;
        compressedSize: number;
        uncompressedSize: number;
      }> = [];
      const validFileEntries: Array<{
        zipObj: JSZip.JSZipObject;
        sanitizedPath: string;
        compressedSize: number;
        declaredUncompressed: number;
        lastModified: number;
      }> = [];

      let declaredTotalUncompressed = 0;

      for (const entry of rawEntries) {
        const rawName = entry.name;
        const pathCheck = sanitizeArchivePath(rawName);

        if (!pathCheck.safe) {
          blockedEntries.push(rawName);
          extraWarnings.push({
            code: 'PATH_TRAVERSAL',
            entryPath: rawName,
            message: `Blocked unsafe entry "${rawName}": ${pathCheck.reason}.`,
          });
          continue;
        }

        if (pathCheck.isSystemNoise) {
          continue;
        }

        if (entry.dir) {
          if (pathCheck.sanitizedPath) {
            folderSet.add(pathCheck.sanitizedPath);
          }
          continue;
        }

        const { compressedSize, uncompressedSize } = getZipInternalSizes(entry);
        if (uncompressedSize > HARD_ARCHIVE_LIMIT_BYTES) {
          throw new Error(
            `Entry "${pathCheck.sanitizedPath}" exceeds the browser memory safety limit.`
          );
        }
        declaredTotalUncompressed += uncompressedSize;
        if (declaredTotalUncompressed > HARD_ARCHIVE_LIMIT_BYTES) {
          throw new Error(
            `Total extracted size exceeds the ${Math.round(
              HARD_ARCHIVE_LIMIT_BYTES / (1024 * 1024)
            )} MB browser safety ceiling.`
          );
        }

        const entryDateMs =
          entry.date instanceof Date && Number.isFinite(entry.date.getTime())
            ? entry.date.getTime()
            : Date.now();

        validFileEntries.push({
          zipObj: entry,
          sanitizedPath: pathCheck.sanitizedPath,
          compressedSize,
          declaredUncompressed: uncompressedSize,
          lastModified: entryDateMs,
        });
      }

      if (validFileEntries.length === 0 && folderSet.size === 0 && blockedEntries.length === 0) {
        throw new Error(
          'No readable files were found. Please verify this is a valid ZIP archive.'
        );
      }

      const totalFiles = validFileEntries.length;
      const estimatedTotalBytes = Math.max(declaredTotalUncompressed, buffer.byteLength);
      const extractWeight = generateThumbnails ? 68 : 88;
      const extracted: ExtractedWorkerEntry[] = [];
      let totalRunningUncompressed = 0;

      for (let i = 0; i < totalFiles; i++) {
        if (isJobCancelled(jobId)) {
          throw new Error('Archive extraction was cancelled.');
        }

        const item = validFileEntries[i];
        let entryBytes: Uint8Array;
        try {
          entryBytes = await item.zipObj.async('uint8array', (meta) => {
            const intra = meta.percent / 100;
            const overallRatio = (i + intra) / Math.max(1, totalFiles);
            emit({
              jobId,
              phase: 'extracting',
              percent: Math.min(8 + Math.round(overallRatio * extractWeight), 94),
              processedFiles: i,
              totalFiles,
              currentFile: item.sanitizedPath,
              bytesProcessed: totalRunningUncompressed,
              totalBytes: estimatedTotalBytes,
            });
          });
        } catch (err) {
          extraWarnings.push({
            code: 'SKIPPED_SYSTEM',
            entryPath: item.sanitizedPath,
            message: `Could not decompress "${item.sanitizedPath}": ${
              err instanceof Error ? err.message : 'Corrupted entry'
            }`,
          });
          continue;
        }

        const actualSize = entryBytes.byteLength;
        totalRunningUncompressed += actualSize;

        if (totalRunningUncompressed > HARD_ARCHIVE_LIMIT_BYTES) {
          throw new Error(
            `Total extracted size exceeds the ${Math.round(
              HARD_ARCHIVE_LIMIT_BYTES / (1024 * 1024)
            )} MB browser safety ceiling.`
          );
        }

        if (
          item.compressedSize > 0 &&
          actualSize > DECOMPRESSION_BOMB_MIN_BYTES &&
          actualSize / item.compressedSize > DECOMPRESSION_BOMB_RATIO
        ) {
          throw new Error(
            `Potential decompression bomb detected on "${item.sanitizedPath}".`
          );
        }

        sizeInfoList.push({
          path: item.sanitizedPath,
          compressedSize: item.compressedSize,
          uncompressedSize: actualSize,
        });

        const mimeType = getMimeType(item.sanitizedPath);
        const exifTs =
          mimeType === 'image/jpeg' ? extractExifCaptureTimestamp(entryBytes, mimeType) : null;

        // Ensure standalone transferable ArrayBuffer (zero-copy when already exact)
        const exactBuffer =
          entryBytes.buffer instanceof ArrayBuffer &&
          entryBytes.byteOffset === 0 &&
          entryBytes.byteLength === entryBytes.buffer.byteLength
            ? entryBytes.buffer
            : entryBytes.slice().buffer;

        extracted.push({
          path: item.sanitizedPath,
          data: exactBuffer,
          size: actualSize,
          compressedSize: item.compressedSize,
          lastModified: item.lastModified,
          capturedAt: exifTs ?? undefined,
        });

        const overallRatio = (i + 1) / Math.max(1, totalFiles);
        emit(
          {
            jobId,
            phase: 'extracting',
            percent: Math.min(8 + Math.round(overallRatio * extractWeight), 94),
            processedFiles: i + 1,
            totalFiles,
            currentFile: item.sanitizedPath,
            bytesProcessed: totalRunningUncompressed,
            totalBytes: Math.max(estimatedTotalBytes, totalRunningUncompressed),
          },
          i === totalFiles - 1
        );
      }

      // Off-main-thread thumbnail generation & metric sampling (width, height, luminance)
      let thumbnailsGenerated = 0;
      if (generateThumbnails) {
        const thumbTargets = extracted
          .map((entry, index) => ({ entry, index, mimeType: getMimeType(entry.path) }))
          .filter(({ entry, mimeType }) => canGenerateOffscreenThumbnail(entry.path, mimeType));

        const totalThumbs = thumbTargets.length;
        if (totalThumbs > 0) {
          emit(
            {
              jobId,
              phase: 'thumbnails',
              percent: 78,
              processedFiles: 0,
              totalFiles: totalThumbs,
              currentFile: thumbTargets[0].entry.path,
              thumbnailsGenerated: 0,
              totalThumbnails: totalThumbs,
            },
            true
          );

          let doneThumbs = 0;
          await runSmallPool(totalThumbs, thumbnailConcurrency, async (tIdx) => {
            if (isJobCancelled(jobId)) return;
            const target = thumbTargets[tIdx];
            const thumb = await createThumbnailOffscreen(
              new Uint8Array(target.entry.data),
              target.mimeType,
              { maxEdge: thumbnailMaxEdge, quality: thumbnailQuality }
            );
            if (thumb) {
              target.entry.thumbnailData = thumb.buffer;
              target.entry.thumbnailMimeType = thumb.mimeType;
              target.entry.width = thumb.width;
              target.entry.height = thumb.height;
              target.entry.luminance = thumb.luminance;
              thumbnailsGenerated += 1;
            }
            doneThumbs += 1;
            emit(
              {
                jobId,
                phase: 'thumbnails',
                percent: Math.min(98, 78 + Math.round((doneThumbs / totalThumbs) * 20)),
                processedFiles: doneThumbs,
                totalFiles: totalThumbs,
                currentFile: target.entry.path,
                thumbnailsGenerated,
                totalThumbnails: totalThumbs,
              },
              doneThumbs === totalThumbs
            );
          });

          if (isJobCancelled(jobId)) {
            throw new Error('Archive extraction was cancelled.');
          }
        }
      }

      const baseReport = validateArchiveLimits(sizeInfoList);
      const mergedReport: ArchiveSecurityReport = {
        ...baseReport,
        valid: baseReport.valid,
        warnings: [...extraWarnings, ...baseReport.warnings],
        blockedEntries: [...new Set([...blockedEntries, ...baseReport.blockedEntries])],
      };

      const transferables: Transferable[] = [];
      for (const entry of extracted) {
        transferables.push(entry.data);
        if (entry.thumbnailData) {
          transferables.push(entry.thumbnailData);
        }
      }

      const result: WorkerExtractResult = {
        entries: extracted,
        folders: Array.from(folderSet),
        report: mergedReport,
        thumbnailsGenerated,
      };

      return Comlink.transfer(result, transferables);
    } finally {
      cancelledJobs.delete(jobId);
    }
  },

  async generateThumbnail(
    buffer: ArrayBuffer,
    mimeType: string,
    options?: ThumbnailOptions
  ): Promise<WorkerThumbnailResult | null> {
    const thumb = await createThumbnailOffscreen(new Uint8Array(buffer), mimeType, options);
    if (!thumb) return null;
    return Comlink.transfer(thumb, [thumb.buffer]);
  },

  async packArchive(
    entries: PackWorkerEntry[],
    jobId: string,
    onProgress?: (evt: ArchiveProgressEvent) => void
  ): Promise<ArrayBuffer> {
    cancelledJobs.delete(jobId);
    const emit = createThrottledEmitter(onProgress, 100);
    const total = entries.length;

    try {
      const zip = new JSZip();
      for (let i = 0; i < total; i++) {
        if (isJobCancelled(jobId)) {
          throw new Error('Archive packing was cancelled.');
        }
        const entry = entries[i];
        zip.file(entry.path, entry.data, { binary: true });
      }

      const outBuffer = await zip.generateAsync(
        {
          type: 'arraybuffer',
          compression: 'DEFLATE',
          compressionOptions: { level: 6 },
        },
        (meta) => {
          emit({
            jobId,
            phase: 'packing',
            percent: Math.min(99, Math.round(meta.percent)),
            processedFiles: Math.round((meta.percent / 100) * total),
            totalFiles: total,
            currentFile: meta.currentFile || 'Compressing archive...',
          });
        }
      );

      if (isJobCancelled(jobId)) {
        throw new Error('Archive packing was cancelled.');
      }

      emit(
        {
          jobId,
          phase: 'complete',
          percent: 100,
          processedFiles: total,
          totalFiles: total,
          currentFile: 'Archive ready',
        },
        true
      );

      return Comlink.transfer(outBuffer, [outBuffer]);
    } finally {
      cancelledJobs.delete(jobId);
    }
  },

  cancelJob(jobId: string): void {
    cancelledJobs.add(jobId);
  },
};

export type ArchiveWorkerApi = typeof archiveWorkerApi;

Comlink.expose(archiveWorkerApi);
