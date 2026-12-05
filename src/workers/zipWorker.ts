import { Unzip, UnzipInflate, Zip, ZipDeflate } from 'fflate';
import {
  DECOMPRESSION_BOMB_MIN_BYTES,
  DECOMPRESSION_BOMB_RATIO,
  HARD_ARCHIVE_LIMIT_BYTES,
  MAX_ENTRY_COUNT_LIMIT,
  sanitizeArchivePath,
  validateArchiveLimits,
} from '../utils/archiveSecurity';
import type { ArchiveSecurityReport, ArchiveSecurityWarning } from '../types/workspace';

export interface ExtractRequest {
  type: 'extract';
  id: string;
  buffer: ArrayBuffer;
}

export interface PackRequest {
  type: 'pack';
  id: string;
  entries: Array<{ path: string; data: ArrayBuffer }>;
}

export interface ExtractedRawEntry {
  path: string;
  data: ArrayBuffer;
  size: number;
  compressedSize: number;
}

export interface ExtractResponse {
  type: 'extract_complete';
  id: string;
  entries: ExtractedRawEntry[];
  folders: string[];
  report: ArchiveSecurityReport;
}

export interface PackResponse {
  type: 'pack_complete';
  id: string;
  buffer: ArrayBuffer;
}

export interface WorkerProgressEvent {
  type: 'progress';
  id: string;
  percent: number;
  processedFiles: number;
  totalFiles: number;
  currentFile: string;
}

export interface WorkerErrorEvent {
  type: 'error';
  id: string;
  message: string;
}

self.onmessage = (event: MessageEvent<ExtractRequest | PackRequest>) => {
  const msg = event.data;
  if (msg.type === 'extract') {
    handleExtract(msg);
  } else if (msg.type === 'pack') {
    handlePack(msg);
  }
};

function handleExtract(req: ExtractRequest) {
  try {
    const bytes = new Uint8Array(req.buffer);
    const extracted: ExtractedRawEntry[] = [];
    const folderSet = new Set<string>();
    const sizeInfoList: Array<{ path: string; compressedSize: number; uncompressedSize: number }> = [];
    const extraWarnings: ArchiveSecurityWarning[] = [];
    const blockedEntries: string[] = [];

    let totalRunningUncompressed = 0;
    let entryCount = 0;
    let abortedReason: string | null = null;

    const unzipper = new Unzip();
    unzipper.register(UnzipInflate);

    unzipper.onfile = (file) => {
      if (abortedReason) return;
      entryCount += 1;
      if (entryCount > MAX_ENTRY_COUNT_LIMIT) {
        abortedReason = `Archive exceeds the safe limit of ${MAX_ENTRY_COUNT_LIMIT.toLocaleString()} entries.`;
        return;
      }

      const rawName = file.name;
      const isDir = rawName.endsWith('/');
      const pathCheck = sanitizeArchivePath(rawName);

      if (!pathCheck.safe) {
        blockedEntries.push(rawName);
        extraWarnings.push({
          code: 'PATH_TRAVERSAL',
          entryPath: rawName,
          message: `Blocked unsafe entry "${rawName}": ${pathCheck.reason}.`,
        });
        return;
      }

      if (pathCheck.isSystemNoise) {
        return;
      }

      if (isDir) {
        folderSet.add(pathCheck.sanitizedPath);
        return;
      }

      const estimatedOriginal = file.originalSize ?? 0;
      const estimatedCompressed = file.size ?? 0;

      sizeInfoList.push({
        path: pathCheck.sanitizedPath,
        compressedSize: estimatedCompressed,
        uncompressedSize: estimatedOriginal,
      });

      if (estimatedOriginal > HARD_ARCHIVE_LIMIT_BYTES) {
        abortedReason = `Entry "${pathCheck.sanitizedPath}" exceeds the browser memory safety limit.`;
        return;
      }

      const chunks: Uint8Array[] = [];
      let entryBytes = 0;

      file.ondata = (err, chunk, final) => {
        if (abortedReason) return;
        if (err) {
          extraWarnings.push({
            code: 'SKIPPED_SYSTEM',
            entryPath: pathCheck.sanitizedPath,
            message: `Could not decompress "${pathCheck.sanitizedPath}": ${err.message}`,
          });
          return;
        }

        if (chunk && chunk.length > 0) {
          entryBytes += chunk.length;
          totalRunningUncompressed += chunk.length;

          if (totalRunningUncompressed > HARD_ARCHIVE_LIMIT_BYTES) {
            abortedReason = `Total extracted size exceeds the ${Math.round(HARD_ARCHIVE_LIMIT_BYTES / (1024 * 1024))} MB browser safety ceiling.`;
            return;
          }

          if (
            estimatedCompressed > 0 &&
            entryBytes > DECOMPRESSION_BOMB_MIN_BYTES &&
            entryBytes / estimatedCompressed > DECOMPRESSION_BOMB_RATIO
          ) {
            abortedReason = `Potential decompression bomb detected on "${pathCheck.sanitizedPath}".`;
            return;
          }

          chunks.push(chunk);
        }

        if (final) {
          const combined = new Uint8Array(entryBytes);
          let offset = 0;
          for (const c of chunks) {
            combined.set(c, offset);
            offset += c.length;
          }

          extracted.push({
            path: pathCheck.sanitizedPath,
            data: combined.buffer,
            size: entryBytes,
            compressedSize: estimatedCompressed,
          });
        }
      };

      file.start();
    };

    const CHUNK_SIZE = 2 * 1024 * 1024;
    const totalLength = bytes.length;
    if (totalLength === 0) {
      throw new Error('The selected ZIP file is empty (0 bytes).');
    }

    let lastProgressAt = 0;
    for (let offset = 0; offset < totalLength; offset += CHUNK_SIZE) {
      if (abortedReason) break;
      const end = Math.min(offset + CHUNK_SIZE, totalLength);
      const slice = bytes.subarray(offset, end);
      const isFinal = end >= totalLength;
      unzipper.push(slice, isFinal);

      const now = performance.now();
      if (isFinal || now - lastProgressAt >= 120) {
        lastProgressAt = now;
        const percent = Math.min(95, Math.round((end / totalLength) * 90) + 5);
        const progress: WorkerProgressEvent = {
          type: 'progress',
          id: req.id,
          percent,
          processedFiles: extracted.length,
          totalFiles: Math.max(entryCount, extracted.length),
          currentFile: extracted[extracted.length - 1]?.path || 'Inspecting archive...',
        };
        self.postMessage(progress);
      }
    }

    if (abortedReason) {
      const errResp: WorkerErrorEvent = {
        type: 'error',
        id: req.id,
        message: abortedReason,
      };
      self.postMessage(errResp);
      return;
    }

    if (extracted.length === 0 && folderSet.size === 0 && blockedEntries.length === 0) {
      throw new Error('No readable files were found. Please verify this is a valid ZIP archive.');
    }

    const baseReport = validateArchiveLimits(sizeInfoList);
    const mergedReport: ArchiveSecurityReport = {
      ...baseReport,
      valid: baseReport.valid && !abortedReason,
      warnings: [...extraWarnings, ...baseReport.warnings],
      blockedEntries: [...new Set([...blockedEntries, ...baseReport.blockedEntries])],
    };

    const transferList = extracted.map((e) => e.data);
    const response: ExtractResponse = {
      type: 'extract_complete',
      id: req.id,
      entries: extracted,
      folders: Array.from(folderSet),
      report: mergedReport,
    };

    self.postMessage(response, { transfer: transferList });
  } catch (error) {
    const errResp: WorkerErrorEvent = {
      type: 'error',
      id: req.id,
      message: error instanceof Error ? error.message : 'Failed to extract ZIP archive.',
    };
    self.postMessage(errResp);
  }
}

function handlePack(req: PackRequest) {
  try {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    const zipper = new Zip((err, chunk, final) => {
      if (err) {
        const errResp: WorkerErrorEvent = {
          type: 'error',
          id: req.id,
          message: err.message,
        };
        self.postMessage(errResp);
        return;
      }
      if (chunk && chunk.length > 0) {
        chunks.push(chunk);
        totalBytes += chunk.length;
      }
      if (final) {
        const out = new Uint8Array(totalBytes);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.length;
        }
        const resp: PackResponse = {
          type: 'pack_complete',
          id: req.id,
          buffer: out.buffer,
        };
        self.postMessage(resp, { transfer: [out.buffer] });
      }
    });

    const total = req.entries.length;
    req.entries.forEach((entry, index) => {
      const deflater = new ZipDeflate(entry.path, { level: 6 });
      zipper.add(deflater);
      deflater.push(new Uint8Array(entry.data), true);

      if (index % 5 === 0 || index === total - 1) {
        const progress: WorkerProgressEvent = {
          type: 'progress',
          id: req.id,
          percent: Math.round(((index + 1) / Math.max(1, total)) * 95),
          processedFiles: index + 1,
          totalFiles: total,
          currentFile: entry.path,
        };
        self.postMessage(progress);
      }
    });

    zipper.end();
  } catch (error) {
    const errResp: WorkerErrorEvent = {
      type: 'error',
      id: req.id,
      message: error instanceof Error ? error.message : 'Failed to build ZIP archive.',
    };
    self.postMessage(errResp);
  }
}
