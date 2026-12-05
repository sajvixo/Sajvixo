import type {
  AspectRatio,
  EnhancePreset,
  RecentArchiveRecord,
  SavedSlideshowRecord,
  SlideshowTemplateId,
  SlideTransition,
  ThemeMode,
  WorkspaceFile,
  WorkspacePreferences,
} from '../types/workspace';

const DB_NAME = 'sajvixo-workspace-db';
const DB_VERSION = 3;
const STORE_FILES = 'files';
const STORE_FILE_META = 'fileMeta';
const STORE_META = 'meta';

/** Shared zero-byte placeholder for dehydrated WorkspaceFile stubs (0 bytes RAM per file). */
export const EMPTY_FILE_BYTES = new Uint8Array(0);

export const DEFAULT_PREFERENCES: WorkspacePreferences = {
  viewMode: 'grid',
  sortBy: 'name',
  sortDir: 'asc',
  includeSubfolders: true,
  defaultSlideDuration: 4,
  defaultAspectRatio: '16:9',
  sidebarCollapsed: false,
  autoEnhanceOnUpload: true,
};

export interface PersistedSlideMeta {
  id: string;
  fileId: string;
  duration: number;
  transition: SlideTransition;
  caption?: string;
  width?: number;
  height?: number;
  luminance?: number;
}

export interface PersistedStudioState {
  title?: string;
  templateId?: SlideshowTemplateId;
  slides: PersistedSlideMeta[];
  aspectRatio: AspectRatio;
  musicVolume?: number;
  audioName?: string;
  audioMimeType?: string;
  audioData?: ArrayBuffer;
  updatedAt?: number;
}

interface StoredFileRecord {
  id: string;
  name: string;
  path: string;
  folderPath: string;
  extension: string;
  size: number;
  compressedSize?: number;
  category: WorkspaceFile['category'];
  mimeType: string;
  lastModified: number;
  buffer: ArrayBuffer | Blob;
  thumbnailBuffer?: ArrayBuffer | Blob;
  thumbnailMimeType?: string;
  capturedAt?: number;
  width?: number;
  height?: number;
  luminance?: number;
  originalBuffer?: ArrayBuffer | Blob;
  originalSize?: number;
  enhancedPreset?: EnhancePreset;
}

interface StoredFileMetaRecord {
  id: string;
  name: string;
  path: string;
  folderPath: string;
  extension: string;
  size: number;
  compressedSize?: number;
  category: WorkspaceFile['category'];
  mimeType: string;
  lastModified: number;
  thumbnailBuffer?: ArrayBuffer;
  thumbnailMimeType?: string;
  capturedAt?: number;
  width?: number;
  height?: number;
  luminance?: number;
  originalSize?: number;
  hasOriginal?: boolean;
  enhancedPreset?: EnhancePreset;
}

export interface OfflineIndexProgress {
  phase: 'reading' | 'migrating';
  indexed: number;
  total: number;
}

export interface LoadedFilePayload {
  data: Uint8Array;
  originalData?: Uint8Array;
  hasOriginal: boolean;
  originalSize?: number;
  thumbnailData?: Uint8Array;
  thumbnailMimeType?: string;
}

function yieldTick(delayMs = 0): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, delayMs));
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'id' });
      }
      // Instant <1ms metadata-only store; existing v2 `files` records remain untouched
      // and are indexed 1-by-1 in low-RAM background slices without hanging mobile devices.
      if (!db.objectStoreNames.contains(STORE_FILE_META)) {
        db.createObjectStore(STORE_FILE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
  });
}

const IDB_BATCH_MAX_FILES = 16;
const IDB_BATCH_MAX_BYTES = 16 * 1024 * 1024;
const META_FLUSH_BATCH = 16;
const META_CURSOR_YIELD_EVERY = 80;

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function rawFieldToUint8(value: ArrayBuffer | Blob | undefined): Promise<Uint8Array | undefined> {
  if (!value) return undefined;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return new Uint8Array(await value.arrayBuffer());
  }
  return undefined;
}

async function rawFieldToArrayBuffer(
  value: ArrayBuffer | Blob | undefined
): Promise<ArrayBuffer | undefined> {
  if (!value) return undefined;
  if (value instanceof ArrayBuffer) return value;
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return value.arrayBuffer();
  }
  return undefined;
}

function toStoredRecord(file: WorkspaceFile): StoredFileRecord {
  return {
    id: file.id,
    name: file.name,
    path: file.path,
    folderPath: file.folderPath,
    extension: file.extension,
    size: file.size,
    compressedSize: file.compressedSize,
    category: file.category,
    mimeType: file.mimeType,
    lastModified: file.lastModified,
    buffer: toExactArrayBuffer(file.data),
    thumbnailBuffer: file.thumbnailData ? toExactArrayBuffer(file.thumbnailData) : undefined,
    thumbnailMimeType: file.thumbnailMimeType,
    capturedAt: file.capturedAt,
    width: file.width,
    height: file.height,
    luminance: file.luminance,
    originalBuffer: file.originalData ? toExactArrayBuffer(file.originalData) : undefined,
    originalSize: file.originalSize,
    enhancedPreset: file.enhancedPreset,
  };
}

function toStoredMetaRecord(
  file: WorkspaceFile,
  existingThumb?: { buffer?: ArrayBuffer; mimeType?: string }
): StoredFileMetaRecord {
  return {
    id: file.id,
    name: file.name,
    path: file.path,
    folderPath: file.folderPath,
    extension: file.extension,
    size: file.size,
    compressedSize: file.compressedSize,
    category: file.category,
    mimeType: file.mimeType,
    lastModified: file.lastModified,
    thumbnailBuffer: file.thumbnailData
      ? toExactArrayBuffer(file.thumbnailData)
      : existingThumb?.buffer,
    thumbnailMimeType: file.thumbnailMimeType ?? existingThumb?.mimeType,
    capturedAt: file.capturedAt,
    width: file.width,
    height: file.height,
    luminance: file.luminance,
    originalSize: file.originalSize,
    hasOriginal: Boolean(file.hasOriginal || file.originalData),
    enhancedPreset: file.enhancedPreset,
  };
}

function metaRecordToStub(rec: StoredFileMetaRecord): WorkspaceFile {
  // Keep only an object URL for the tiny thumbnail — avoid retaining a duplicate Uint8Array in JS heap
  const thumbnailUrl =
    rec.thumbnailBuffer && rec.thumbnailBuffer.byteLength > 0
      ? URL.createObjectURL(
          new Blob([rec.thumbnailBuffer], { type: rec.thumbnailMimeType || 'image/jpeg' })
        )
      : undefined;

  return {
    id: rec.id,
    name: rec.name,
    path: rec.path,
    folderPath: rec.folderPath,
    extension: rec.extension,
    size: rec.size,
    compressedSize: rec.compressedSize,
    category: rec.category,
    mimeType: rec.mimeType,
    lastModified: rec.lastModified,
    capturedAt: rec.capturedAt,
    width: rec.width,
    height: rec.height,
    luminance: rec.luminance,
    data: EMPTY_FILE_BYTES,
    blobUrl: undefined,
    dataLoaded: false,
    thumbnailData: undefined,
    thumbnailMimeType: rec.thumbnailMimeType,
    thumbnailUrl,
    originalData: undefined,
    originalSize: rec.originalSize,
    hasOriginal: Boolean(rec.hasOriginal),
    enhancedPreset: rec.enhancedPreset,
  };
}

/**
 * Produces a zero-RAM dehydrated stub for a file whose binary bytes are already
 * persisted in IndexedDB (preserving its lightweight thumbnailUrl and metadata).
 */
export function dehydrateWorkspaceFile(file: WorkspaceFile): WorkspaceFile {
  if (file.dataLoaded === false && !file.blobUrl && !file.originalData && file.data.byteLength === 0) {
    return file;
  }
  return {
    ...file,
    data: EMPTY_FILE_BYTES,
    blobUrl: undefined,
    thumbnailData: undefined,
    originalData: undefined,
    hasOriginal: Boolean(file.hasOriginal || file.originalData),
    dataLoaded: false,
  };
}

function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function writeFullRecordsInBatches(db: IDBDatabase, files: WorkspaceFile[]): Promise<void> {
  let cursor = 0;
  while (cursor < files.length) {
    const tx = db.transaction([STORE_FILES, STORE_FILE_META], 'readwrite');
    const fileStore = tx.objectStore(STORE_FILES);
    const metaStore = tx.objectStore(STORE_FILE_META);
    let batchBytes = 0;
    let batchCount = 0;

    while (cursor < files.length) {
      const file = files[cursor];
      const weight = file.data.byteLength + (file.originalData?.byteLength ?? 0);
      if (
        batchCount > 0 &&
        (batchCount >= IDB_BATCH_MAX_FILES || batchBytes + weight > IDB_BATCH_MAX_BYTES)
      ) {
        break;
      }
      fileStore.put(toStoredRecord(file));
      metaStore.put(toStoredMetaRecord(file));
      batchBytes += weight;
      batchCount += 1;
      cursor += 1;
    }

    await waitForTransaction(tx);
    if (cursor < files.length) {
      await yieldTick(0);
    }
  }
}

async function writeMetaOnlyRecords(db: IDBDatabase, files: WorkspaceFile[]): Promise<void> {
  if (files.length === 0) return;
  const tx = db.transaction(STORE_FILE_META, 'readwrite');
  const metaStore = tx.objectStore(STORE_FILE_META);
  for (const file of files) {
    const getReq = metaStore.get(file.id);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredFileMetaRecord | undefined;
      metaStore.put(
        toStoredMetaRecord(file, {
          buffer: existing?.thumbnailBuffer,
          mimeType: existing?.thumbnailMimeType,
        })
      );
    };
  }
  await waitForTransaction(tx);
}

/**
 * Updates metadata fields (e.g. rename/move) in `fileMeta` without reading or
 * rewriting megabyte binary payloads in `files`.
 */
export async function updateWorkspaceFileMeta(files: WorkspaceFile[]): Promise<void> {
  if (files.length === 0) return;
  try {
    const db = await openDatabase();
    try {
      await writeMetaOnlyRecords(db, files);
    } finally {
      db.close();
    }
  } catch {
    // Graceful fallback when storage is unavailable
  }
}

/** Saves or refreshes a single tiny thumbnail inside `fileMeta` without touching raw payload bytes. */
export async function saveWorkspaceFileThumbnail(
  id: string,
  thumbnailData: Uint8Array,
  thumbnailMimeType: string,
  dims?: { width?: number; height?: number; luminance?: number }
): Promise<void> {
  try {
    const thumbBuf = toExactArrayBuffer(thumbnailData);
    const db = await openDatabase();
    try {
      const tx = db.transaction(STORE_FILE_META, 'readwrite');
      const store = tx.objectStore(STORE_FILE_META);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredFileMetaRecord | undefined;
        if (existing) {
          existing.thumbnailBuffer = thumbBuf;
          existing.thumbnailMimeType = thumbnailMimeType;
          if (dims?.width) existing.width = dims.width;
          if (dims?.height) existing.height = dims.height;
          if (typeof dims?.luminance === 'number') existing.luminance = dims.luminance;
          store.put(existing);
        }
      };
      await waitForTransaction(tx);
    } finally {
      db.close();
    }
  } catch {
    // Non-fatal thumbnail cache write failure
  }
}

/**
 * Safely persists files to IndexedDB in yielded low-RAM batches.
 * Any dehydrated stub (`dataLoaded === false`) updates ONLY `fileMeta` so binary
 * payloads already on disk are never overwritten with empty bytes.
 */
export async function upsertWorkspaceFiles(files: WorkspaceFile[]): Promise<boolean> {
  if (files.length === 0) return true;
  try {
    const fullFiles = files.filter((f) => f.dataLoaded !== false);
    const metaOnly = files.filter((f) => f.dataLoaded === false);

    const db = await openDatabase();
    try {
      if (fullFiles.length > 0) {
        await writeFullRecordsInBatches(db, fullFiles);
      }
      if (metaOnly.length > 0) {
        await writeMetaOnlyRecords(db, metaOnly);
      }
    } finally {
      db.close();
    }
    return true;
  } catch {
    // Graceful fallback when storage quota is reached
    return false;
  }
}

export async function deleteWorkspaceFiles(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction([STORE_FILES, STORE_FILE_META], 'readwrite');
      const fileStore = tx.objectStore(STORE_FILES);
      const metaStore = tx.objectStore(STORE_FILE_META);
      for (const id of ids) {
        fileStore.delete(id);
        metaStore.delete(id);
      }
      await waitForTransaction(tx);
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage errors silently
  }
}

export async function saveWorkspaceFiles(files: WorkspaceFile[]): Promise<boolean> {
  try {
    const db = await openDatabase();
    try {
      const clearTx = db.transaction([STORE_FILES, STORE_FILE_META], 'readwrite');
      clearTx.objectStore(STORE_FILES).clear();
      clearTx.objectStore(STORE_FILE_META).clear();
      await waitForTransaction(clearTx);

      const fullFiles = files.filter((f) => f.dataLoaded !== false);
      if (fullFiles.length > 0) {
        await writeFullRecordsInBatches(db, fullFiles);
      }
    } finally {
      db.close();
    }
    return true;
  } catch {
    // Graceful fallback when storage quota is reached
    return false;
  }
}

async function readAllFileMetaChunked(
  db: IDBDatabase,
  options?: {
    signal?: AbortSignal;
    onBatch?: (batch: WorkspaceFile[]) => void;
  }
): Promise<{ stubs: WorkspaceFile[]; indexedIds: Set<string> }> {
  const stubs: WorkspaceFile[] = [];
  const indexedIds = new Set<string>();

  // Read lightweight keys first (<50 KB even for thousands of records)
  const keysTx = db.transaction(STORE_FILE_META, 'readonly');
  const keys = (await idbRequest<IDBValidKey[]>(keysTx.objectStore(STORE_FILE_META).getAllKeys()))
    .map((k) => String(k));

  if (keys.length === 0) {
    return { stubs, indexedIds };
  }

  for (let start = 0; start < keys.length; start += META_CURSOR_YIELD_EVERY) {
    if (options?.signal?.aborted) break;
    const end = Math.min(keys.length, start + META_CURSOR_YIELD_EVERY);
    const tx = db.transaction(STORE_FILE_META, 'readonly');
    const store = tx.objectStore(STORE_FILE_META);
    const pending = [];
    for (let i = start; i < end; i++) {
      pending.push(idbRequest<StoredFileMetaRecord | undefined>(store.get(keys[i])));
    }
    const records = await Promise.all(pending);
    if (options?.signal?.aborted) break;

    const batchStubs: WorkspaceFile[] = [];
    for (const rec of records) {
      if (!rec) continue;
      indexedIds.add(rec.id);
      const stub = metaRecordToStub(rec);
      stubs.push(stub);
      batchStubs.push(stub);
    }
    if (batchStubs.length > 0) {
      options?.onBatch?.(batchStubs);
    }
    if (end < keys.length) {
      await yieldTick(0);
    }
  }

  return { stubs, indexedIds };
}

/**
 * Loads ONLY lightweight file metadata + thumbnails from IndexedDB so even a
 * multi-gigabyte offline workspace opens in <150ms with ~10 MB RAM.
 *
 * If legacy v2 binary records exist in `files` without `fileMeta` entries yet,
 * performs a one-time O(1)-RAM migration (1 record at a time with main-thread
 * yields and incremental flushes) so existing offline files are never lost and
 * never hang the phone.
 */
export async function loadWorkspaceFileIndex(options?: {
  signal?: AbortSignal;
  onBatch?: (batch: WorkspaceFile[]) => void;
  onProgress?: (progress: OfflineIndexProgress | null) => void;
}): Promise<WorkspaceFile[]> {
  try {
    const db = await openDatabase();
    try {
      if (options?.signal?.aborted) return [];

      // 1. Read already-indexed lightweight metadata entries
      const { stubs, indexedIds } = await readAllFileMetaChunked(db, {
        signal: options?.signal,
        onBatch: options?.onBatch,
      });

      if (options?.signal?.aborted) return stubs;

      // 2. Key-only check on `files` store (<5ms, <50 KB RAM) to detect unindexed legacy v2 rows
      const fileKeysTx = db.transaction(STORE_FILES, 'readonly');
      const allFileKeys = (
        await idbRequest<IDBValidKey[]>(fileKeysTx.objectStore(STORE_FILES).getAllKeys())
      ).map((k) => String(k));

      const missingKeys = allFileKeys.filter((k) => !indexedIds.has(k));
      if (missingKeys.length === 0) {
        options?.onProgress?.(null);
        return stubs;
      }

      // 3. One-time gentle O(1)-RAM background indexing for legacy v2 records
      const total = missingKeys.length;
      let indexed = 0;
      let metaFlushQueue: StoredFileMetaRecord[] = [];
      let stubBatchQueue: WorkspaceFile[] = [];
      let lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

      options?.onProgress?.({ phase: 'migrating', indexed: 0, total });

      const flushQueues = async () => {
        if (options?.signal?.aborted) {
          metaFlushQueue = [];
          stubBatchQueue = [];
          return;
        }
        if (metaFlushQueue.length > 0) {
          const writeTx = db.transaction(STORE_FILE_META, 'readwrite');
          const metaStore = writeTx.objectStore(STORE_FILE_META);
          for (const m of metaFlushQueue) {
            metaStore.put(m);
          }
          await waitForTransaction(writeTx);
          metaFlushQueue = [];
        }
        if (stubBatchQueue.length > 0) {
          const toEmit = stubBatchQueue;
          stubBatchQueue = [];
          options?.onBatch?.(toEmit);
        }
      };

      for (const key of missingKeys) {
        if (options?.signal?.aborted) break;

        let approxBytes = 0;
        try {
          const readTx = db.transaction(STORE_FILES, 'readonly');
          const rec = await idbRequest<StoredFileRecord | undefined>(
            readTx.objectStore(STORE_FILES).get(key)
          );
          if (rec && !options?.signal?.aborted) {
            approxBytes =
              (rec.size || 0) + (rec.originalSize || (rec.originalBuffer ? rec.size : 0));
            const thumbBuf = await rawFieldToArrayBuffer(rec.thumbnailBuffer);
            const metaRec: StoredFileMetaRecord = {
              id: rec.id,
              name: rec.name,
              path: rec.path,
              folderPath: rec.folderPath,
              extension: rec.extension,
              size: rec.size,
              compressedSize: rec.compressedSize,
              category: rec.category,
              mimeType: rec.mimeType,
              lastModified: rec.lastModified,
              thumbnailBuffer: thumbBuf,
              thumbnailMimeType: rec.thumbnailMimeType,
              capturedAt: rec.capturedAt,
              width: rec.width,
              height: rec.height,
              luminance: rec.luminance,
              originalSize: rec.originalSize,
              hasOriginal: Boolean(rec.originalBuffer),
              enhancedPreset: rec.enhancedPreset,
            };
            metaFlushQueue.push(metaRec);
            const stub = metaRecordToStub(metaRec);
            stubs.push(stub);
            stubBatchQueue.push(stub);
          }
          // `rec` (including rec.buffer & rec.originalBuffer) goes out of scope immediately for GC!
        } catch {
          // Skip a single unreadable record without blocking the rest of the library
        }

        indexed += 1;

        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const isLargeRecord = approxBytes >= 4 * 1024 * 1024;
        const isHugeRecord = approxBytes >= 20 * 1024 * 1024;

        if (metaFlushQueue.length >= META_FLUSH_BATCH || isHugeRecord) {
          await flushQueues();
          options?.onProgress?.({ phase: 'migrating', indexed, total });
        }

        if (isHugeRecord) {
          // Give mobile browser GC a full frame to release large video/raw ArrayBuffers
          await yieldTick(24);
          lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        } else if (isLargeRecord || now - lastYieldAt >= 12) {
          options?.onProgress?.({ phase: 'migrating', indexed, total });
          await yieldTick(0);
          lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        }
      }

      await flushQueues();
      options?.onProgress?.(null);
      return stubs;
    } finally {
      db.close();
    }
  } catch {
    options?.onProgress?.(null);
    return [];
  }
}

/**
 * Fetches ONLY one file's binary payload from IndexedDB on demand.
 * Set `includeOriginal: true` only when comparing Before/After, reverting,
 * re-enhancing, or exporting originals.
 */
export async function loadWorkspaceFilePayload(
  id: string,
  options?: { includeOriginal?: boolean }
): Promise<LoadedFilePayload | null> {
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction(STORE_FILES, 'readonly');
      const rec = await idbRequest<StoredFileRecord | undefined>(
        tx.objectStore(STORE_FILES).get(id)
      );
      if (!rec) return null;

      const data = (await rawFieldToUint8(rec.buffer)) ?? EMPTY_FILE_BYTES;
      const hasOriginal = Boolean(rec.originalBuffer);
      const originalData = options?.includeOriginal
        ? await rawFieldToUint8(rec.originalBuffer)
        : undefined;
      const thumbnailData = await rawFieldToUint8(rec.thumbnailBuffer);

      return {
        data,
        originalData,
        hasOriginal,
        originalSize: rec.originalSize ?? originalData?.byteLength,
        thumbnailData,
        thumbnailMimeType: rec.thumbnailMimeType,
      };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * Resolves a file's raw bytes from RAM if already hydrated, or loads them once
 * directly from IndexedDB without pinning the bytes in React state.
 */
export async function resolveWorkspaceFileBytes(
  file: WorkspaceFile,
  options?: { preferOriginal?: boolean }
): Promise<Uint8Array> {
  const preferOriginal = Boolean(options?.preferOriginal);
  if (preferOriginal) {
    if (file.originalData && file.originalData.byteLength > 0) {
      return file.originalData;
    }
    if (file.hasOriginal) {
      const loaded = await loadWorkspaceFilePayload(file.id, { includeOriginal: true });
      if (loaded?.originalData) return loaded.originalData;
      if (loaded?.data) return loaded.data;
    }
  }

  if (file.dataLoaded !== false && (file.data.byteLength > 0 || file.size === 0)) {
    return file.data;
  }

  const loaded = await loadWorkspaceFilePayload(file.id, {
    includeOriginal: preferOriginal,
  });
  if (!loaded) {
    throw new Error(`Offline data for "${file.name}" is no longer available in browser storage.`);
  }
  return preferOriginal && loaded.originalData ? loaded.originalData : loaded.data;
}

/** Backwards-compatible alias returning lightweight metadata+thumbnail stubs. */
export async function loadWorkspaceFiles(): Promise<WorkspaceFile[]> {
  return loadWorkspaceFileIndex();
}

export async function saveMetaValue<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(value, key);
      await waitForTransaction(tx);
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage errors silently
  }
}

export async function loadMetaValue<T>(key: string): Promise<T | null> {
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const result = await idbRequest<T | undefined>(tx.objectStore(STORE_META).get(key));
      return result ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function saveRecentArchives(records: RecentArchiveRecord[]): Promise<void> {
  await saveMetaValue('recentArchives', records.slice(0, 10));
}

export async function loadRecentArchives(): Promise<RecentArchiveRecord[]> {
  return (await loadMetaValue<RecentArchiveRecord[]>('recentArchives')) ?? [];
}

export async function saveSavedSlideshows(records: SavedSlideshowRecord[]): Promise<void> {
  await saveMetaValue('savedSlideshows', records.slice(0, 12));
}

export async function loadSavedSlideshows(): Promise<SavedSlideshowRecord[]> {
  return (await loadMetaValue<SavedSlideshowRecord[]>('savedSlideshows')) ?? [];
}

export async function estimateLocalStorageUsage(
  workspaceBytesFallback: number
): Promise<{ usedBytes: number; quotaBytes: number; percent: number }> {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      const quota = est.quota && est.quota > 0 ? est.quota : 500 * 1024 * 1024;
      const used = Math.max(est.usage ?? 0, workspaceBytesFallback);
      const percent = Math.min(100, Math.max(0.1, (used / quota) * 100));
      return { usedBytes: used, quotaBytes: quota, percent };
    }
  } catch {
    // Fallback below
  }
  const quotaBytes = 500 * 1024 * 1024;
  return {
    usedBytes: workspaceBytesFallback,
    quotaBytes,
    percent: Math.min(100, (workspaceBytesFallback / quotaBytes) * 100),
  };
}

export function loadPreferencesSync(): WorkspacePreferences {
  try {
    const raw = localStorage.getItem('sajvixo_prefs');
    if (!raw) return DEFAULT_PREFERENCES;
    return { ...DEFAULT_PREFERENCES, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferencesSync(prefs: WorkspacePreferences): void {
  try {
    localStorage.setItem('sajvixo_prefs', JSON.stringify(prefs));
  } catch {
    // Ignore localStorage failures
  }
}

export function loadThemeSync(): ThemeMode {
  try {
    const raw = localStorage.getItem('sajvixo_theme');
    return raw === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function saveThemeSync(theme: ThemeMode): void {
  try {
    localStorage.setItem('sajvixo_theme', theme);
  } catch {
    // Ignore
  }
}
