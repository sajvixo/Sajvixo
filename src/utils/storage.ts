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
import { createSafePreviewBlob } from './archiveSecurity';

const DB_NAME = 'sajvixo-workspace-db';
const DB_VERSION = 2;
const STORE_FILES = 'files';
const STORE_META = 'meta';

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
  buffer: ArrayBuffer;
  thumbnailBuffer?: ArrayBuffer;
  thumbnailMimeType?: string;
  capturedAt?: number;
  width?: number;
  height?: number;
  luminance?: number;
  originalBuffer?: ArrayBuffer;
  originalSize?: number;
  enhancedPreset?: EnhancePreset;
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
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

const IDB_BATCH_MAX_FILES = 24;
const IDB_BATCH_MAX_BYTES = 24 * 1024 * 1024;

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

function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

async function writeRecordsInBatches(db: IDBDatabase, files: WorkspaceFile[]): Promise<void> {
  let cursor = 0;
  while (cursor < files.length) {
    const tx = db.transaction(STORE_FILES, 'readwrite');
    const store = tx.objectStore(STORE_FILES);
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
      store.put(toStoredRecord(file));
      batchBytes += weight;
      batchCount += 1;
      cursor += 1;
    }

    await waitForTransaction(tx);
    if (cursor < files.length) {
      // Yield a tick between heavy write batches so browser stays responsive
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
}

export async function upsertWorkspaceFiles(files: WorkspaceFile[]): Promise<void> {
  if (files.length === 0) return;
  try {
    const db = await openDatabase();
    try {
      await writeRecordsInBatches(db, files);
    } finally {
      db.close();
    }
  } catch {
    // Graceful fallback when storage quota is reached
  }
}

export async function deleteWorkspaceFiles(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction(STORE_FILES, 'readwrite');
      const store = tx.objectStore(STORE_FILES);
      for (const id of ids) {
        store.delete(id);
      }
      await waitForTransaction(tx);
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage errors silently
  }
}

export async function saveWorkspaceFiles(files: WorkspaceFile[]): Promise<void> {
  try {
    const db = await openDatabase();
    try {
      const clearTx = db.transaction(STORE_FILES, 'readwrite');
      clearTx.objectStore(STORE_FILES).clear();
      await waitForTransaction(clearTx);

      if (files.length > 0) {
        await writeRecordsInBatches(db, files);
      }
    } finally {
      db.close();
    }
  } catch {
    // Graceful fallback when storage quota is reached
  }
}

export async function loadWorkspaceFiles(): Promise<WorkspaceFile[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_FILES, 'readonly');
    const store = tx.objectStore(STORE_FILES);
    const req = store.getAll();

    const records = await new Promise<StoredFileRecord[]>((resolve, reject) => {
      req.onsuccess = () => resolve((req.result as StoredFileRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    return records.map((rec) => {
      const data = new Uint8Array(rec.buffer);
      const blob = createSafePreviewBlob(data, rec.name, rec.mimeType);
      const blobUrl = URL.createObjectURL(blob);
      const thumbnailData = rec.thumbnailBuffer
        ? new Uint8Array(rec.thumbnailBuffer)
        : undefined;
      const thumbnailMimeType = rec.thumbnailMimeType;
      const thumbnailUrl = thumbnailData
        ? URL.createObjectURL(
            new Blob([rec.thumbnailBuffer!], { type: thumbnailMimeType || 'image/jpeg' })
          )
        : undefined;
      const originalData = rec.originalBuffer
        ? new Uint8Array(rec.originalBuffer)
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
        data,
        blobUrl,
        thumbnailData,
        thumbnailMimeType,
        thumbnailUrl,
        originalData,
        originalSize: rec.originalSize,
        enhancedPreset: rec.enhancedPreset,
      };
    });
  } catch {
    return [];
  }
}

export async function saveMetaValue<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(value, key);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage errors silently
  }
}

export async function loadMetaValue<T>(key: string): Promise<T | null> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(key);
    const result = await new Promise<T | null>((resolve, reject) => {
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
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
