import {
  archiveWorkerService,
  type ArchiveExtractionResult,
} from '../services/archiveWorkerService';
import type { ExtractionProgress } from '../types/workspace';
import { getSafeDownloadMimeType } from './archiveSecurity';

export type ExtractionResult = ArchiveExtractionResult;

export async function extractZipArchive(
  file: File,
  onProgress?: (progress: ExtractionProgress) => void,
  signal?: AbortSignal
): Promise<ExtractionResult> {
  return archiveWorkerService.extractZip(file, {
    onProgress,
    signal,
    generateThumbnails: true,
    thumbnailMaxEdge: 320,
    thumbnailQuality: 0.78,
  });
}

export async function generateImageThumbnail(
  sourceBytes: Uint8Array,
  mimeType: string,
  options?: { maxEdge?: number; quality?: number }
) {
  return archiveWorkerService.generateThumbnail(sourceBytes, mimeType, options);
}

export async function buildZipArchive(
  files: Array<{ path: string; data: Uint8Array }>,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  return archiveWorkerService.packZip(files, onProgress, signal);
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const safeMime = getSafeDownloadMimeType(filename, blob.type);
  const safeBlob = safeMime !== blob.type ? new Blob([blob], { type: safeMime }) : blob;
  const url = URL.createObjectURL(safeBlob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
