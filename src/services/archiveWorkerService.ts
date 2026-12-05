import * as Comlink from 'comlink';
import type {
  ArchiveSecurityReport,
  ExtractionProgress,
  WorkspaceFile,
} from '../types/workspace';
import {
  createSafePreviewBlob,
  detectMediaCategory,
  getFileExtension,
  getMimeType,
  splitPath,
} from '../utils/archiveSecurity';
import type {
  ArchiveProgressEvent,
  ArchiveWorkerApi,
  ThumbnailOptions,
  WorkerThumbnailResult,
} from '../workers/archiveWorker';

export interface ArchiveExtractionResult {
  files: WorkspaceFile[];
  folders: string[];
  report: ArchiveSecurityReport;
  thumbnailsGenerated: number;
}

export interface ArchiveServiceEventMap {
  progress: ArchiveProgressEvent;
  complete: { jobId: string; kind: 'extract' | 'pack'; itemCount: number };
  error: { jobId: string; message: string };
  cancelled: { jobId: string };
}

export type ArchiveServiceEventType = keyof ArchiveServiceEventMap;

const IDLE_TERMINATE_MS = 30_000;

/**
 * Reusable Comlink-powered Web Worker service with a typed EventTarget progress
 * tracking system for non-blocking JSZip extraction, ZIP packing, and off-thread
 * image thumbnail generation.
 */
export class ArchiveWorkerService {
  private worker: Worker | null = null;
  private proxy: Comlink.Remote<ArchiveWorkerApi> | null = null;
  private activeJobCount = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly events = new EventTarget();
  private readonly activeJobIds = new Set<string>();

  private ensureProxy(): Comlink.Remote<ArchiveWorkerApi> {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.worker || !this.proxy) {
      this.worker = new Worker(new URL('../workers/archiveWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onerror = () => {
        // Reset worker cleanly so subsequent operations respawn a healthy instance
        this.dispose();
      };
      this.proxy = Comlink.wrap<ArchiveWorkerApi>(this.worker);
    }
    return this.proxy;
  }

  private scheduleIdleCleanup(): void {
    if (this.activeJobCount > 0) return;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.activeJobCount === 0) {
        this.dispose();
      }
    }, IDLE_TERMINATE_MS);
  }

  private emit<K extends ArchiveServiceEventType>(
    type: K,
    detail: ArchiveServiceEventMap[K]
  ): void {
    this.events.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /**
   * Subscribe to typed worker lifecycle and progress events (`progress`, `complete`, `error`, `cancelled`).
   * Returns an unsubscribe function.
   */
  public on<K extends ArchiveServiceEventType>(
    type: K,
    listener: (payload: ArchiveServiceEventMap[K]) => void
  ): () => void {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<ArchiveServiceEventMap[K]>;
      listener(custom.detail);
    };
    this.events.addEventListener(type, handler);
    return () => this.events.removeEventListener(type, handler);
  }

  public async extractZip(
    file: File,
    options: {
      onProgress?: (progress: ExtractionProgress) => void;
      signal?: AbortSignal;
      generateThumbnails?: boolean;
      thumbnailMaxEdge?: number;
      thumbnailQuality?: number;
    } = {}
  ): Promise<ArchiveExtractionResult> {
    const jobId = `extract-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (options.signal?.aborted) {
      this.emit('cancelled', { jobId });
      throw new Error('Archive extraction was cancelled.');
    }

    const forwardProgress = (evt: ArchiveProgressEvent) => {
      this.emit('progress', evt);
      if (evt.phase === 'packing') return;
      options.onProgress?.({
        phase: evt.phase,
        percent: evt.percent,
        processedFiles: evt.processedFiles,
        totalFiles: evt.totalFiles,
        currentFile: evt.currentFile,
        thumbnailsGenerated: evt.thumbnailsGenerated,
        totalThumbnails: evt.totalThumbnails,
        bytesProcessed: evt.bytesProcessed,
        totalBytes: evt.totalBytes,
      });
    };

    forwardProgress({
      jobId,
      phase: 'reading',
      percent: 3,
      processedFiles: 0,
      totalFiles: 0,
      currentFile: file.name,
      bytesProcessed: 0,
      totalBytes: file.size,
    });

    const arrayBuffer = await file.arrayBuffer();
    if (options.signal?.aborted) {
      this.emit('cancelled', { jobId });
      throw new Error('Archive extraction was cancelled.');
    }

    const remote = this.ensureProxy();
    this.activeJobCount += 1;
    this.activeJobIds.add(jobId);

    const onAbort = () => {
      void this.cancelJob(jobId);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const proxiedCallback = Comlink.proxy((evt: ArchiveProgressEvent) => {
      forwardProgress(evt);
    });

    try {
      const raw = await remote.extractArchive(
        Comlink.transfer(arrayBuffer, [arrayBuffer]),
        {
          jobId,
          generateThumbnails: options.generateThumbnails ?? true,
          thumbnailMaxEdge: options.thumbnailMaxEdge ?? 320,
          thumbnailQuality: options.thumbnailQuality ?? 0.78,
          thumbnailConcurrency: 2,
        },
        proxiedCallback
      );

      const now = Date.now();
      const files: WorkspaceFile[] = raw.entries.map((entry, idx) => {
        const { folderPath, name } = splitPath(entry.path);
        const data = new Uint8Array(entry.data);
        const mimeType = getMimeType(name);
        const blobUrl = URL.createObjectURL(createSafePreviewBlob(data, name, mimeType));

        let thumbnailData: Uint8Array | undefined;
        let thumbnailUrl: string | undefined;
        let thumbnailMimeType: string | undefined;
        if (entry.thumbnailData && entry.thumbnailData.byteLength > 0) {
          thumbnailMimeType = entry.thumbnailMimeType || 'image/jpeg';
          thumbnailData = new Uint8Array(entry.thumbnailData);
          thumbnailUrl = URL.createObjectURL(
            new Blob([entry.thumbnailData], { type: thumbnailMimeType })
          );
        }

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
          lastModified: entry.lastModified || now,
          capturedAt: entry.capturedAt,
          data,
          blobUrl,
          thumbnailData,
          thumbnailMimeType,
          thumbnailUrl,
          width: entry.width,
          height: entry.height,
          luminance: entry.luminance,
        };
      });

      forwardProgress({
        jobId,
        phase: 'complete',
        percent: 100,
        processedFiles: files.length,
        totalFiles: files.length,
        currentFile: 'Extraction complete',
        thumbnailsGenerated: raw.thumbnailsGenerated,
        totalThumbnails: raw.thumbnailsGenerated,
      });
      this.emit('complete', { jobId, kind: 'extract', itemCount: files.length });

      return {
        files,
        folders: raw.folders,
        report: raw.report,
        thumbnailsGenerated: raw.thumbnailsGenerated,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to extract ZIP archive.';
      if (options.signal?.aborted || msg.toLowerCase().includes('cancelled')) {
        this.emit('cancelled', { jobId });
        throw new Error('Archive extraction was cancelled.');
      }
      this.emit('error', { jobId, message: msg });
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      this.activeJobIds.delete(jobId);
      this.activeJobCount = Math.max(0, this.activeJobCount - 1);
      // Release Comlink MessagePort backing the progress proxy callback
      const releasable = proxiedCallback as unknown as { [Comlink.releaseProxy]?: () => void };
      if (typeof releasable[Comlink.releaseProxy] === 'function') {
        releasable[Comlink.releaseProxy]!();
      }
      this.scheduleIdleCleanup();
    }
  }

  public async generateThumbnail(
    sourceBytes: Uint8Array,
    mimeType: string,
    options?: ThumbnailOptions
  ): Promise<{
    data: Uint8Array;
    mimeType: string;
    url: string;
    width: number;
    height: number;
    luminance: number;
  } | null> {
    if (
      typeof Worker !== 'function' ||
      mimeType === 'image/gif' ||
      mimeType === 'image/svg+xml'
    ) {
      return null;
    }

    const remote = this.ensureProxy();
    this.activeJobCount += 1;
    try {
      const copy = new Uint8Array(sourceBytes.byteLength);
      copy.set(sourceBytes);
      const res: WorkerThumbnailResult | null = await remote.generateThumbnail(
        Comlink.transfer(copy.buffer, [copy.buffer]),
        mimeType,
        options
      );
      if (!res || res.buffer.byteLength === 0) return null;
      const data = new Uint8Array(res.buffer);
      const url = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }));
      return {
        data,
        mimeType: res.mimeType,
        url,
        width: res.width,
        height: res.height,
        luminance: res.luminance,
      };
    } catch {
      return null;
    } finally {
      this.activeJobCount = Math.max(0, this.activeJobCount - 1);
      this.scheduleIdleCleanup();
    }
  }

  public async packZip(
    files: Array<{ path: string; data: Uint8Array }>,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<Blob> {
    const jobId = `pack-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (signal?.aborted) {
      throw new Error('Archive packing was cancelled.');
    }

    const remote = this.ensureProxy();
    this.activeJobCount += 1;
    this.activeJobIds.add(jobId);

    const onAbort = () => {
      void this.cancelJob(jobId);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const clonedEntries = files.map((f) => {
      const copy = new Uint8Array(f.data.byteLength);
      copy.set(f.data);
      return { path: f.path, data: copy.buffer };
    });

    const proxiedCallback = Comlink.proxy((evt: ArchiveProgressEvent) => {
      this.emit('progress', evt);
      onProgress?.(evt.percent);
    });

    try {
      const outBuffer = await remote.packArchive(
        Comlink.transfer(
          clonedEntries,
          clonedEntries.map((e) => e.data)
        ),
        jobId,
        proxiedCallback
      );
      onProgress?.(100);
      this.emit('complete', { jobId, kind: 'pack', itemCount: files.length });
      return new Blob([outBuffer], { type: 'application/zip' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build ZIP archive.';
      if (signal?.aborted || msg.toLowerCase().includes('cancelled')) {
        this.emit('cancelled', { jobId });
        throw new Error('Archive packing was cancelled.');
      }
      this.emit('error', { jobId, message: msg });
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.activeJobIds.delete(jobId);
      this.activeJobCount = Math.max(0, this.activeJobCount - 1);
      const releasable = proxiedCallback as unknown as { [Comlink.releaseProxy]?: () => void };
      if (typeof releasable[Comlink.releaseProxy] === 'function') {
        releasable[Comlink.releaseProxy]!();
      }
      this.scheduleIdleCleanup();
    }
  }

  public async cancelJob(jobId: string): Promise<void> {
    if (!this.proxy) return;
    try {
      await this.proxy.cancelJob(jobId);
    } catch {
      // ignore if worker already terminated
    }
  }

  public cancelAll(): void {
    const ids = Array.from(this.activeJobIds);
    for (const id of ids) {
      this.emit('cancelled', { jobId: id });
    }
    this.activeJobIds.clear();
    this.dispose();
  }

  public dispose(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.proxy) {
      try {
        this.proxy[Comlink.releaseProxy]();
      } catch {
        // ignore
      }
      this.proxy = null;
    }
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }
}

export const archiveWorkerService = new ArchiveWorkerService();
