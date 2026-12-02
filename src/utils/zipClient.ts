import type {
  ArchiveSecurityReport,
  ExtractionProgress,
  WorkspaceFile,
} from '../types/workspace';
import {
  detectMediaCategory,
  getFileExtension,
  getMimeType,
  splitPath,
} from './archiveSecurity';
import type {
  ExtractResponse,
  PackResponse,
  WorkerErrorEvent,
  WorkerProgressEvent,
} from '../workers/zipWorker';

function createWorkerInstance(): Worker {
  return new Worker(new URL('../workers/zipWorker.ts', import.meta.url), {
    type: 'module',
  });
}

export interface ExtractionResult {
  files: WorkspaceFile[];
  folders: string[];
  report: ArchiveSecurityReport;
}

export async function extractZipArchive(
  file: File,
  onProgress?: (progress: ExtractionProgress) => void
): Promise<ExtractionResult> {
  onProgress?.({
    phase: 'reading',
    percent: 4,
    processedFiles: 0,
    totalFiles: 0,
    currentFile: file.name,
  });

  const arrayBuffer = await file.arrayBuffer();

  return new Promise<ExtractionResult>((resolve, reject) => {
    const worker = createWorkerInstance();
    const requestId = `extract-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    worker.onmessage = (
      ev: MessageEvent<ExtractResponse | WorkerProgressEvent | WorkerErrorEvent>
    ) => {
      const msg = ev.data;
      if (msg.id !== requestId) return;

      if (msg.type === 'progress') {
        onProgress?.({
          phase: 'extracting',
          percent: msg.percent,
          processedFiles: msg.processedFiles,
          totalFiles: msg.totalFiles,
          currentFile: msg.currentFile,
        });
      } else if (msg.type === 'error') {
        worker.terminate();
        reject(new Error(msg.message));
      } else if (msg.type === 'extract_complete') {
        worker.terminate();
        const now = Date.now();
        const files: WorkspaceFile[] = msg.entries.map((entry, idx) => {
          const { folderPath, name } = splitPath(entry.path);
          const data = new Uint8Array(entry.data);
          const mimeType = getMimeType(name);
          const blob = new Blob([data], { type: mimeType });
          const blobUrl = URL.createObjectURL(blob);

          return {
            id: `${now}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            path: entry.path,
            folderPath,
            extension: getFileExtension(name),
            size: entry.size,
            compressedSize: entry.compressedSize,
            category: detectMediaCategory(name),
            mimeType,
            lastModified: now,
            data,
            blobUrl,
          };
        });

        onProgress?.({
          phase: 'complete',
          percent: 100,
          processedFiles: files.length,
          totalFiles: files.length,
          currentFile: 'Extraction complete',
        });

        resolve({
          files,
          folders: msg.folders,
          report: msg.report,
        });
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'ZIP worker encountered an unexpected error.'));
    };

    worker.postMessage(
      {
        type: 'extract',
        id: requestId,
        buffer: arrayBuffer,
      },
      [arrayBuffer]
    );
  });
}

export async function buildZipArchive(
  files: Array<{ path: string; data: Uint8Array }>,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const worker = createWorkerInstance();
    const requestId = `pack-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    worker.onmessage = (
      ev: MessageEvent<PackResponse | WorkerProgressEvent | WorkerErrorEvent>
    ) => {
      const msg = ev.data;
      if (msg.id !== requestId) return;

      if (msg.type === 'progress') {
        onProgress?.(msg.percent);
      } else if (msg.type === 'error') {
        worker.terminate();
        reject(new Error(msg.message));
      } else if (msg.type === 'pack_complete') {
        worker.terminate();
        onProgress?.(100);
        resolve(new Blob([msg.buffer], { type: 'application/zip' }));
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'ZIP packer worker encountered an error.'));
    };

    const clonedEntries = files.map((f) => {
      const copy = new Uint8Array(f.data.byteLength);
      copy.set(f.data);
      return { path: f.path, data: copy.buffer };
    });

    worker.postMessage(
      {
        type: 'pack',
        id: requestId,
        entries: clonedEntries,
      },
      clonedEntries.map((e) => e.data)
    );
  });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
