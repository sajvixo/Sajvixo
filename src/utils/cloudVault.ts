import {
  Bytes,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AspectRatio,
  AudioTrack,
  SlideItem,
  SlideshowTemplateId,
  WorkspaceFile,
} from '../types/workspace';
import { createSafePreviewBlob, formatBytes, getMimeType } from './archiveSecurity';
import {
  base64ToUint8,
  createVaultV2StreamPlan,
  decryptVaultMeta,
  decryptVaultPayload,
  decryptVaultV2Chunk,
  deriveVaultAesKey,
  deriveVaultId,
  deriveWriteProof,
  encryptVaultMetaWithKey,
  encryptVaultV2Chunk,
  MAX_VAULT_CHUNKS,
  MAX_VAULT_CIPHER_BYTES,
  normalizeVaultUsername,
  randomBytes,
  randomHex,
  sha256Hex,
  uint8ToBase64,
  validateVaultCredentials,
  VaultV2StreamAssembler,
  type VaultSummaryMeta,
  type VaultWorkspaceFileEntry,
  type VaultWorkspaceSnapshot,
} from './cryptoVault';
import { getImageProcessingConcurrency, optimizeImageForCloud } from './imageEnhance';
import { loadWorkspaceFilePayload, resolveWorkspaceFileBytes } from './storage';
import {
  createProgressThrottler,
  formatTransferStats,
  isAbortError,
  raceWithAbortAndTimeout,
  retryTransient,
  runConcurrentIndices,
  yieldToMainThread,
} from './transferPool';

// 5 * 900 KB raw (~6.0 MB JSON wire payload) stays comfortably under Firestore's 10 MiB batch RPC limit
const CHUNKS_PER_BATCH = 5;
// 4 concurrent writeBatch commits in flight keeps ~18 MB max buffered RAM while boosting throughput 4-5x
const UPLOAD_CONCURRENCY = 4;
// Sliding-window parallel downloads for fast cross-device unlock without head-of-line stalls
const DOWNLOAD_PARALLEL = 10;
const DOWNLOAD_MAX_LOOKAHEAD = 16;
const HEADER_OP_TIMEOUT_MS = 20_000;
const BATCH_WRITE_TIMEOUT_MS = 45_000;
const CHUNK_READ_TIMEOUT_MS = 30_000;
const FIRESTORE_MAX_CIPHER_BYTES = 1_650_000_000;

export const COMPACT_HEAVY_FILE_BYTES = 50 * 1024 * 1024; // 50 MB optional skip for huge videos/audio

export type CloudStorageMode = 'original' | 'compact' | 'optimized';

export interface CloudVaultProgress {
  phase:
    | 'optimizing'
    | 'packing'
    | 'encrypting'
    | 'uploading'
    | 'downloading'
    | 'decrypting'
    | 'finalizing';
  percent: number;
  detail: string;
}

export interface SaveCloudVaultResult {
  vaultId: string;
  normalizedUsername: string;
  meta: VaultSummaryMeta;
  chunkCount: number;
  totalCipherBytes: number;
  skippedHeavyFiles: number;
  optimizedImagesCount: number;
  savedOptimizationBytes: number;
}

export interface LoadCloudVaultResult {
  vaultId: string;
  normalizedUsername: string;
  meta: VaultSummaryMeta;
  files: WorkspaceFile[];
  explicitFolders: string[];
  studio: {
    title: string;
    templateId: SlideshowTemplateId;
    aspectRatio: AspectRatio;
    musicVolume: number;
    slides: SlideItem[];
    audioTrack: AudioTrack | null;
  };
}

interface FirestoreVaultHeaderDoc {
  vaultId: string;
  ownerUid: string;
  version: number;
  status: 'pending' | 'active' | 'cleared';
  writeNonce: string;
  writeProofHash: string;
  lastWriteProof: string;
  kdfSalt: string;
  metaIv: string;
  wrappedMeta: string;
  dataIv: string;
  activeRevision: string;
  chunkCount: number;
  totalCipherBytes: number;
  pendingRevision: string;
  pendingChunkCount: number;
  pendingBatchTokenHash: string;
  pendingKdfSalt: string;
  pendingMetaIv: string;
  pendingWrappedMeta: string;
  pendingDataIv: string;
  pendingTotalCipherBytes: number;
}

function isPermissionDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('permission_denied') || msg.includes('missing or insufficient permissions');
}

export const FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
// Firestore Enterprise Spark free tier includes 40,000 write units/day (1 KiB per unit ≈ 39 MB/day)
export const SPARK_DAILY_WRITE_LIMIT_BYTES = 39 * 1024 * 1024;

function formatQuotaErrorIfApplicable(err: unknown): Error | null {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('free daily write units per project')) {
    return new Error(
      'Firebase free-tier daily write quota reached (40k write units ≈ 39 MB/day; resets at midnight Pacific). Use P2P Beam (QR) for unlimited direct transfer, or upgrade your database.'
    );
  }
  if (lower.includes('free daily read units per project')) {
    return new Error(
      `Firestore daily free-tier read quota reached. Quota resets at midnight Pacific, or you can upgrade your database here: ${FIRESTORE_UPGRADE_URL}`
    );
  }
  if (
    lower.includes('resource-exhausted') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded')
  ) {
    return new Error(
      'Cloud database quota exceeded (free tier includes ~39 MB/day of writes and resets at midnight Pacific). Use P2P Beam (QR), Web Photos mode, or upgrade your database.'
    );
  }
  if (lower.includes('did not respond within')) {
    return err instanceof Error ? err : new Error(raw);
  }
  return null;
}

const WRITE_STALL_MESSAGE =
  'Cloud database did not respond within 20s. Your connection may be offline, or the Firebase free-tier daily write quota (~39 MB/day) has been reached (resets at midnight Pacific).';
const READ_STALL_MESSAGE =
  'Cloud database did not respond within 20s. Check your internet connection or try again shortly.';

export function getRootFolderForFile(file: Pick<WorkspaceFile, 'folderPath'>): string {
  if (!file.folderPath) return '';
  const idx = file.folderPath.indexOf('/');
  return idx === -1 ? file.folderPath : file.folderPath.slice(0, idx);
}

function filterFilesByFolders(
  files: WorkspaceFile[],
  selectedRootFolders?: string[]
): WorkspaceFile[] {
  if (!selectedRootFolders) return files;
  const allowed = new Set(selectedRootFolders);
  return files.filter((f) => allowed.has(getRootFolderForFile(f)));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Cloud Vault operation was cancelled. Your previous saved vault is untouched.');
  }
}

function requireSignedInUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Sign in with Google above to protect and access your private Cloud Vault.');
  }
  return uid;
}

const DELETE_CHUNKS_PER_BATCH = 100;

/** Best-effort reclamation of superseded or cleared encrypted chunk documents to save storage quota. */
async function deleteRevisionChunks(
  vaultId: string,
  revision: string,
  chunkCount: number
): Promise<void> {
  if (!revision || chunkCount <= 0) return;
  for (let start = 0; start < chunkCount; start += DELETE_CHUNKS_PER_BATCH) {
    const end = Math.min(chunkCount, start + DELETE_CHUNKS_PER_BATCH);
    const batch = writeBatch(db);
    for (let idx = start; idx < end; idx++) {
      batch.delete(doc(db, 'vaults', vaultId, 'chunks', `${revision}_${idx}`));
    }
    try {
      await raceWithAbortAndTimeout(batch.commit(), {
        timeoutMs: HEADER_OP_TIMEOUT_MS,
        timeoutMessage: 'Chunk cleanup timed out.',
      });
    } catch {
      // Non-fatal: active revision pointer is already committed safely
      break;
    }
  }
}

export function buildVaultSnapshotFromState(params: {
  files: WorkspaceFile[];
  explicitFolders: string[];
  studioTitle: string;
  studioTemplateId: SlideshowTemplateId;
  aspectRatio: AspectRatio;
  musicVolume: number;
  slides: SlideItem[];
  audioTrack: AudioTrack | null;
  storageMode: CloudStorageMode;
  skipHeavyMedia?: boolean;
  selectedRootFolders?: string[];
  preparedEntries?: VaultWorkspaceFileEntry[];
}): {
  snapshot: VaultWorkspaceSnapshot;
  summaryMeta: VaultSummaryMeta;
  skippedHeavyFiles: number;
} {
  let skippedHeavyFiles = 0;
  const folderScoped = filterFilesByFolders(params.files, params.selectedRootFolders);

  const eligibleFiles = folderScoped.filter((f) => {
    if (params.skipHeavyMedia && f.category !== 'image' && f.size > COMPACT_HEAVY_FILE_BYTES) {
      skippedHeavyFiles += 1;
      return false;
    }
    return true;
  });

  const includeOriginals = params.storageMode === 'original';

  const fileEntries: VaultWorkspaceFileEntry[] =
    params.preparedEntries ??
    eligibleFiles.map((f) => ({
      meta: {
        id: f.id,
        name: f.name,
        path: f.path,
        folderPath: f.folderPath,
        extension: f.extension,
        size: f.data.byteLength,
        compressedSize: f.compressedSize,
        category: f.category,
        mimeType: f.mimeType,
        lastModified: f.lastModified,
        enhancedPreset: f.enhancedPreset,
        originalSize: includeOriginals ? f.originalSize : undefined,
        dataByteLength: f.data.byteLength,
        originalByteLength: includeOriginals && f.originalData ? f.originalData.byteLength : 0,
      },
      data: f.data,
      originalData: includeOriginals ? f.originalData : undefined,
    }));

  const eligibleIds = new Set(fileEntries.map((e) => e.meta.id));
  const includedSlides = params.slides.filter((s) => eligibleIds.has(s.fileId));

  const includedFolders = params.selectedRootFolders
    ? params.explicitFolders.filter((folder) => {
        const root = folder.includes('/') ? folder.slice(0, folder.indexOf('/')) : folder;
        return params.selectedRootFolders!.includes(root);
      })
    : params.explicitFolders;

  const includedAudio =
    params.audioTrack?.data &&
    (!params.skipHeavyMedia || params.audioTrack.size <= COMPACT_HEAVY_FILE_BYTES)
      ? {
          name: params.audioTrack.name,
          mimeType: params.audioTrack.mimeType,
          size: params.audioTrack.size,
          data: params.audioTrack.data,
        }
      : undefined;

  const totalPlainBytes = fileEntries.reduce(
    (acc, entry) => acc + entry.data.byteLength + (entry.originalData?.byteLength ?? 0),
    0
  );

  const snapshot: VaultWorkspaceSnapshot = {
    version: 1,
    explicitFolders: includedFolders,
    files: fileEntries,
    studio: {
      title: params.studioTitle,
      templateId: params.studioTemplateId,
      aspectRatio: params.aspectRatio,
      musicVolume: params.musicVolume,
      slides: includedSlides.map((s) => ({
        id: s.id,
        fileId: s.fileId,
        name: s.name,
        duration: s.duration,
        transition: s.transition,
        caption: s.caption,
        width: s.width,
        height: s.height,
        luminance: s.luminance,
      })),
      audio: includedAudio,
    },
  };

  const summaryMeta: VaultSummaryMeta = {
    fileCount: fileEntries.length,
    folderCount: includedFolders.length,
    slideCount: includedSlides.length,
    totalPlainBytes,
    studioTitle: params.studioTitle,
    savedAt: Date.now(),
    compactMode: params.storageMode !== 'original',
  };

  return { snapshot, summaryMeta, skippedHeavyFiles };
}

export async function saveWorkspaceToCloudVault(params: {
  username: string;
  secretKey: string;
  files: WorkspaceFile[];
  explicitFolders: string[];
  studioTitle: string;
  studioTemplateId: SlideshowTemplateId;
  aspectRatio: AspectRatio;
  musicVolume: number;
  slides: SlideItem[];
  audioTrack: AudioTrack | null;
  storageMode: CloudStorageMode;
  skipHeavyMedia?: boolean;
  selectedRootFolders?: string[];
  signal?: AbortSignal;
  onProgress?: (p: CloudVaultProgress) => void;
}): Promise<SaveCloudVaultResult> {
  const check = validateVaultCredentials(params.username, params.secretKey);
  if (!check.valid) {
    throw new Error(check.reason || 'Invalid vault credentials.');
  }

  throwIfAborted(params.signal);

  const folderScoped = filterFilesByFolders(params.files, params.selectedRootFolders);
  const eligibleFiles = folderScoped.filter(
    (f) => !(params.skipHeavyMedia && f.category !== 'image' && f.size > COMPACT_HEAVY_FILE_BYTES)
  );

  let preparedEntries: VaultWorkspaceFileEntry[] | undefined;
  let optimizedImagesCount = 0;
  let savedOptimizationBytes = 0;

  const emitProgress = createProgressThrottler(params.onProgress, 140);

  if (params.storageMode === 'optimized') {
    const entries: VaultWorkspaceFileEntry[] = new Array(eligibleFiles.length);
    const totalImages = eligibleFiles.filter((f) => f.category === 'image').length;
    let processedImages = 0;

    if (totalImages > 0) {
      emitProgress(
        {
          phase: 'optimizing',
          percent: 3,
          detail: `Optimizing ${totalImages} photo${totalImages === 1 ? '' : 's'} in background workers...`,
        },
        true
      );
    }

    await runConcurrentIndices(
      eligibleFiles.length,
      getImageProcessingConcurrency(),
      async (idx) => {
        const f = eligibleFiles[idx];
        throwIfAborted(params.signal);

        const rawBytes = await resolveWorkspaceFileBytes(f);
        throwIfAborted(params.signal);

        if (f.category === 'image') {
          const opt = await optimizeImageForCloud(rawBytes, f.mimeType, { signal: params.signal });
          throwIfAborted(params.signal);
          processedImages += 1;
          if (opt.optimized) {
            optimizedImagesCount += 1;
            savedOptimizationBytes += rawBytes.byteLength - opt.data.byteLength;
          }
          const pct = 3 + Math.round((processedImages / Math.max(1, totalImages)) * 18);
          emitProgress({
            phase: 'optimizing',
            percent: pct,
            detail: `Optimized photo ${processedImages} of ${totalImages}${
              savedOptimizationBytes > 0 ? ` · saved ${formatBytes(savedOptimizationBytes)}` : ''
            }...`,
          });
          entries[idx] = {
            meta: {
              id: f.id,
              name: f.name,
              path: f.path,
              folderPath: f.folderPath,
              extension: f.extension,
              size: opt.data.byteLength,
              compressedSize: f.compressedSize,
              category: f.category,
              mimeType: opt.mimeType,
              lastModified: f.lastModified,
              enhancedPreset: f.enhancedPreset,
              dataByteLength: opt.data.byteLength,
              originalByteLength: 0,
            },
            data: opt.data,
            originalData: undefined,
          };
        } else {
          entries[idx] = {
            meta: {
              id: f.id,
              name: f.name,
              path: f.path,
              folderPath: f.folderPath,
              extension: f.extension,
              size: rawBytes.byteLength,
              compressedSize: f.compressedSize,
              category: f.category,
              mimeType: f.mimeType,
              lastModified: f.lastModified,
              dataByteLength: rawBytes.byteLength,
              originalByteLength: 0,
            },
            data: rawBytes,
            originalData: undefined,
          };
        }
      },
      params.signal
    );

    preparedEntries = entries;
  } else if (
    eligibleFiles.some(
      (f) =>
        f.dataLoaded === false ||
        (params.storageMode === 'original' && f.hasOriginal && !f.originalData)
    )
  ) {
    const includeOriginals = params.storageMode === 'original';
    const entries: VaultWorkspaceFileEntry[] = new Array(eligibleFiles.length);
    for (let idx = 0; idx < eligibleFiles.length; idx++) {
      throwIfAborted(params.signal);
      const f = eligibleFiles[idx];
      let dataBytes = f.data;
      let origBytes = includeOriginals ? f.originalData : undefined;
      if (f.dataLoaded === false || (includeOriginals && f.hasOriginal && !origBytes)) {
        const loaded = await loadWorkspaceFilePayload(f.id, { includeOriginal: includeOriginals });
        if (!loaded) {
          throw new Error(`Offline data for "${f.name}" is missing from browser storage.`);
        }
        dataBytes = loaded.data;
        origBytes = includeOriginals ? loaded.originalData : undefined;
      }
      entries[idx] = {
        meta: {
          id: f.id,
          name: f.name,
          path: f.path,
          folderPath: f.folderPath,
          extension: f.extension,
          size: dataBytes.byteLength,
          compressedSize: f.compressedSize,
          category: f.category,
          mimeType: f.mimeType,
          lastModified: f.lastModified,
          enhancedPreset: f.enhancedPreset,
          originalSize: includeOriginals ? f.originalSize ?? origBytes?.byteLength : undefined,
          dataByteLength: dataBytes.byteLength,
          originalByteLength: origBytes ? origBytes.byteLength : 0,
        },
        data: dataBytes,
        originalData: origBytes,
      };
      if (idx % 12 === 11) {
        emitProgress({
          phase: 'packing',
          percent: 4 + Math.round(((idx + 1) / eligibleFiles.length) * 6),
          detail: `Reading offline files ${idx + 1}/${eligibleFiles.length}...`,
        });
        await yieldToMainThread();
      }
    }
    preparedEntries = entries;
  }

  emitProgress(
    {
      phase: 'packing',
      percent: params.storageMode === 'optimized' ? 23 : 8,
      detail: 'Indexing streaming workspace layout...',
    },
    true
  );

  const { snapshot, summaryMeta, skippedHeavyFiles } = buildVaultSnapshotFromState({
    ...params,
    preparedEntries,
  });

  if (snapshot.files.length === 0 && snapshot.studio.slides.length === 0) {
    throw new Error('No files match your selected folders/filters. Select at least one file.');
  }

  const plan = createVaultV2StreamPlan(snapshot);

  if (
    plan.totalPlainBytes > MAX_VAULT_CIPHER_BYTES ||
    plan.maxCipherBytes > FIRESTORE_MAX_CIPHER_BYTES ||
    plan.chunkCount > MAX_VAULT_CHUNKS
  ) {
    throw new Error(
      `Payload is ${formatBytes(plan.totalPlainBytes)}, which exceeds the ${formatBytes(MAX_VAULT_CIPHER_BYTES)} Cloud Vault limit. Switch to Web-Optimized Photos, Compact mode, or upload folders across separate vaults.`
    );
  }

  throwIfAborted(params.signal);

  params.onProgress?.({
    phase: 'encrypting',
    percent: params.storageMode === 'optimized' ? 27 : 14,
    detail: 'Deriving AES-256-GCM encryption key locally...',
  });

  const kdfSaltBytes = randomBytes(16);
  const metaIvBytes = randomBytes(12);
  const dataIvBytes = randomBytes(12);
  const kdfSaltB64 = uint8ToBase64(kdfSaltBytes);
  const metaIvB64 = uint8ToBase64(metaIvBytes);
  const dataIvB64 = uint8ToBase64(dataIvBytes);

  const aesKey = await deriveVaultAesKey(params.secretKey, kdfSaltBytes);
  const wrappedMetaB64 = await encryptVaultMetaWithKey(summaryMeta, aesKey, metaIvBytes);

  throwIfAborted(params.signal);

  const ownerUid = requireSignedInUid();
  const vaultId = await deriveVaultId(check.normalizedUsername, ownerUid);
  const vaultPath = `vaults/${vaultId}`;
  const vaultRef = doc(db, 'vaults', vaultId);

  let existingHeader: FirestoreVaultHeaderDoc | null = null;
  try {
    const existingSnap = await raceWithAbortAndTimeout(getDoc(vaultRef), {
      signal: params.signal,
      timeoutMs: HEADER_OP_TIMEOUT_MS,
      timeoutMessage: READ_STALL_MESSAGE,
    });
    if (existingSnap.exists()) {
      existingHeader = existingSnap.data() as FirestoreVaultHeaderDoc;
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    const quotaErr = formatQuotaErrorIfApplicable(err);
    if (quotaErr) throw quotaErr;
    handleFirestoreError(err, OperationType.GET, vaultPath);
  }

  const pendingRevision = `rev2_${randomHex(10)}`;
  const batchToken = randomHex(24);
  const pendingBatchTokenHash = await sha256Hex(batchToken);

  const stageWriteNonce = randomHex(16);
  const stageWriteProof = await deriveWriteProof(vaultId, stageWriteNonce, params.secretKey);
  const stageWriteProofHash = await sha256Hex(stageWriteProof);

  params.onProgress?.({
    phase: 'uploading',
    percent: params.storageMode === 'optimized' ? 30 : 20,
    detail: 'Authenticating vault ownership...',
  });

  if (!existingHeader) {
    try {
      await raceWithAbortAndTimeout(
        setDoc(vaultRef, {
          vaultId,
          ownerUid,
          version: 1,
          status: 'pending',
          writeNonce: stageWriteNonce,
          writeProofHash: stageWriteProofHash,
          lastWriteProof: '',
          kdfSalt: '',
          metaIv: '',
          wrappedMeta: '',
          dataIv: '',
          activeRevision: '',
          chunkCount: 0,
          totalCipherBytes: 0,
          pendingRevision,
          pendingChunkCount: plan.chunkCount,
          pendingBatchTokenHash,
          pendingKdfSalt: kdfSaltB64,
          pendingMetaIv: metaIvB64,
          pendingWrappedMeta: wrappedMetaB64,
          pendingDataIv: dataIvB64,
          pendingTotalCipherBytes: plan.maxCipherBytes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        {
          signal: params.signal,
          timeoutMs: HEADER_OP_TIMEOUT_MS,
          timeoutMessage: WRITE_STALL_MESSAGE,
        }
      );
    } catch (err) {
      if (isAbortError(err)) throw err;
      const quotaErr = formatQuotaErrorIfApplicable(err);
      if (quotaErr) throw quotaErr;
      handleFirestoreError(err, OperationType.CREATE, vaultPath);
    }
  } else {
    const lastWriteProof = await deriveWriteProof(
      vaultId,
      existingHeader.writeNonce,
      params.secretKey
    );
    try {
      await raceWithAbortAndTimeout(
        updateDoc(vaultRef, {
          writeNonce: stageWriteNonce,
          writeProofHash: stageWriteProofHash,
          lastWriteProof,
          status: 'pending',
          pendingRevision,
          pendingChunkCount: plan.chunkCount,
          pendingBatchTokenHash,
          pendingKdfSalt: kdfSaltB64,
          pendingMetaIv: metaIvB64,
          pendingWrappedMeta: wrappedMetaB64,
          pendingDataIv: dataIvB64,
          pendingTotalCipherBytes: plan.maxCipherBytes,
          updatedAt: serverTimestamp(),
        }),
        {
          signal: params.signal,
          timeoutMs: HEADER_OP_TIMEOUT_MS,
          timeoutMessage: WRITE_STALL_MESSAGE,
        }
      );
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (isPermissionDeniedError(err)) {
        throw new Error(
          'This vault username is already claimed with a different encryption key. Enter its original key to overwrite, or pick a new username.'
        );
      }
      const quotaErr = formatQuotaErrorIfApplicable(err);
      if (quotaErr) throw quotaErr;
      handleFirestoreError(err, OperationType.UPDATE, vaultPath);
    }
  }

  const totalChunks = plan.chunkCount;
  const totalBatches = Math.ceil(totalChunks / CHUNKS_PER_BATCH);
  const uploadBasePct = params.storageMode === 'optimized' ? 32 : 22;
  const uploadSpanPct = 94 - uploadBasePct;
  let actualCipherBytes = 0;
  let uploadedPlainBytes = 0;
  let completedChunks = 0;
  const uploadStartedAt = Date.now();

  emitProgress(
    {
      phase: 'uploading',
      percent: uploadBasePct,
      detail: `Uploading ${totalChunks} encrypted slice${totalChunks === 1 ? '' : 's'} (${formatBytes(
        plan.totalPlainBytes
      )}) across ${Math.min(UPLOAD_CONCURRENCY, totalBatches)} parallel stream${
        Math.min(UPLOAD_CONCURRENCY, totalBatches) === 1 ? '' : 's'
      }...`,
    },
    true
  );

  await runConcurrentIndices(
    totalBatches,
    UPLOAD_CONCURRENCY,
    async (batchIdx) => {
      throwIfAborted(params.signal);

      const start = batchIdx * CHUNKS_PER_BATCH;
      const end = Math.min(start + CHUNKS_PER_BATCH, totalChunks);
      const indices = Array.from({ length: end - start }, (_, i) => start + i);
      let hadCompressible = false;

      const encryptedBatch = await Promise.all(
        indices.map(async (idx) => {
          const compressible = plan.isChunkCompressible(idx);
          if (compressible) hadCompressible = true;
          const preframedRawSlice = plan.readFramedRawChunk(idx);
          const rawLen = preframedRawSlice.byteLength - 1;
          const cipherBytes = await encryptVaultV2Chunk({
            aesKey,
            baseIv: dataIvBytes,
            preframedRawSlice,
            skipCompression: !compressible,
            vaultId,
            revision: pendingRevision,
            index: idx,
            totalChunks,
          });
          return { idx, rawLen, cipherBytes };
        })
      );

      // Keep UI painting smoothly if zlibSync ran on compressible text/raw chunks
      if (hadCompressible) {
        await yieldToMainThread();
      }
      throwIfAborted(params.signal);

      const batchPlain = encryptedBatch.reduce((sum, item) => sum + item.rawLen, 0);
      const batchCipher = encryptedBatch.reduce(
        (sum, item) => sum + item.cipherBytes.byteLength,
        0
      );

      const commitBatch = async () => {
        const batch = writeBatch(db);
        for (const item of encryptedBatch) {
          const chunkId = `${pendingRevision}_${item.idx}`;
          const chunkRef = doc(db, 'vaults', vaultId, 'chunks', chunkId);
          batch.set(chunkRef, {
            vaultId,
            revision: pendingRevision,
            index: item.idx,
            dataBytes: Bytes.fromUint8Array(item.cipherBytes),
            batchToken,
            createdAt: serverTimestamp(),
          });
        }
        await raceWithAbortAndTimeout(batch.commit(), {
          signal: params.signal,
          timeoutMs: BATCH_WRITE_TIMEOUT_MS,
          timeoutMessage:
            'Cloud upload slice batch timed out after 45s. Connection may be slow or Firebase free-tier daily write quota may be reached (resets tomorrow).',
        });
      };

      let hadTransientRetry = false;
      try {
        await retryTransient(
          async () => {
            try {
              await commitBatch();
            } catch (err) {
              // Because chunks are create-only in Firestore rules, a retry after an ACK timeout
              // may return permission-denied if the atomic writeBatch already succeeded server-side.
              if (hadTransientRetry && isPermissionDeniedError(err)) {
                const probeId = `${pendingRevision}_${encryptedBatch[0].idx}`;
                const probeSnap = await raceWithAbortAndTimeout(
                  getDoc(doc(db, 'vaults', vaultId, 'chunks', probeId)),
                  {
                    signal: params.signal,
                    timeoutMs: HEADER_OP_TIMEOUT_MS,
                    timeoutMessage: READ_STALL_MESSAGE,
                  }
                );
                if (probeSnap.exists()) {
                  return;
                }
              }
              hadTransientRetry = true;
              throw err;
            }
          },
          { maxAttempts: 3, baseDelayMs: 400, signal: params.signal }
        );
      } catch (err) {
        if (params.signal?.aborted) {
          throw new Error(
            'Cloud Vault operation was cancelled. Your previous saved vault is untouched.'
          );
        }
        const quotaErr = formatQuotaErrorIfApplicable(err);
        if (quotaErr) throw quotaErr;
        handleFirestoreError(err, OperationType.WRITE, `${vaultPath}/chunks`);
      }

      completedChunks += encryptedBatch.length;
      uploadedPlainBytes += batchPlain;
      actualCipherBytes += batchCipher;

      const pct = uploadBasePct + Math.round((completedChunks / totalChunks) * uploadSpanPct);
      const stats = formatTransferStats(
        uploadedPlainBytes,
        plan.totalPlainBytes,
        Date.now() - uploadStartedAt
      );
      emitProgress(
        {
          phase: 'uploading',
          percent: pct,
          detail: `Uploaded ${completedChunks}/${totalChunks} slices (${formatBytes(
            uploadedPlainBytes
          )} / ${formatBytes(plan.totalPlainBytes)})${stats ? ` · ${stats}` : ''}`,
        },
        completedChunks === totalChunks
      );
    },
    params.signal
  );

  throwIfAborted(params.signal);

  emitProgress(
    {
      phase: 'finalizing',
      percent: 96,
      detail: 'Committing atomic vault revision...',
    },
    true
  );

  const finalWriteNonce = randomHex(16);
  const finalWriteProof = await deriveWriteProof(vaultId, finalWriteNonce, params.secretKey);
  const finalWriteProofHash = await sha256Hex(finalWriteProof);

  try {
    await raceWithAbortAndTimeout(
      updateDoc(vaultRef, {
        writeNonce: finalWriteNonce,
        writeProofHash: finalWriteProofHash,
        lastWriteProof: stageWriteProof,
        status: 'active',
        kdfSalt: kdfSaltB64,
        metaIv: metaIvB64,
        wrappedMeta: wrappedMetaB64,
        dataIv: dataIvB64,
        activeRevision: pendingRevision,
        chunkCount: totalChunks,
        totalCipherBytes: actualCipherBytes,
        pendingRevision: '',
        pendingChunkCount: 0,
        pendingBatchTokenHash: '',
        pendingKdfSalt: '',
        pendingMetaIv: '',
        pendingWrappedMeta: '',
        pendingDataIv: '',
        pendingTotalCipherBytes: 0,
        updatedAt: serverTimestamp(),
      }),
      {
        signal: params.signal,
        timeoutMs: HEADER_OP_TIMEOUT_MS,
        timeoutMessage: WRITE_STALL_MESSAGE,
      }
    );
  } catch (err) {
    if (isAbortError(err)) throw err;
    const quotaErr = formatQuotaErrorIfApplicable(err);
    if (quotaErr) throw quotaErr;
    handleFirestoreError(err, OperationType.UPDATE, vaultPath);
  }

  // Reclaim storage from replaced revision chunks (best-effort after atomic commit)
  if (
    existingHeader?.activeRevision &&
    existingHeader.activeRevision !== pendingRevision &&
    existingHeader.chunkCount > 0
  ) {
    void deleteRevisionChunks(vaultId, existingHeader.activeRevision, existingHeader.chunkCount);
  }

  params.onProgress?.({
    phase: 'finalizing',
    percent: 100,
    detail: 'Cloud Vault saved persistently.',
  });

  return {
    vaultId,
    normalizedUsername: check.normalizedUsername,
    meta: summaryMeta,
    chunkCount: totalChunks,
    totalCipherBytes: actualCipherBytes,
    skippedHeavyFiles,
    optimizedImagesCount,
    savedOptimizationBytes,
  };
}

function toExactUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Bytes) {
    return value.toUint8Array();
  }
  if (value && typeof (value as { toUint8Array?: unknown }).toUint8Array === 'function') {
    return (value as { toUint8Array: () => Uint8Array }).toUint8Array();
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  return null;
}

export async function loadWorkspaceFromCloudVault(params: {
  username: string;
  secretKey: string;
  signal?: AbortSignal;
  onProgress?: (p: CloudVaultProgress) => void;
}): Promise<LoadCloudVaultResult> {
  const check = validateVaultCredentials(params.username, params.secretKey);
  if (!check.valid) {
    throw new Error(check.reason || 'Invalid vault credentials.');
  }

  throwIfAborted(params.signal);

  const ownerUid = requireSignedInUid();
  const vaultId = await deriveVaultId(check.normalizedUsername, ownerUid);
  const vaultPath = `vaults/${vaultId}`;
  const vaultRef = doc(db, 'vaults', vaultId);

  params.onProgress?.({
    phase: 'downloading',
    percent: 8,
    detail: 'Locating encrypted cloud vault...',
  });

  let header: FirestoreVaultHeaderDoc | null = null;
  try {
    const snap = await raceWithAbortAndTimeout(getDoc(vaultRef), {
      signal: params.signal,
      timeoutMs: HEADER_OP_TIMEOUT_MS,
      timeoutMessage: READ_STALL_MESSAGE,
    });
    if (snap.exists()) {
      header = snap.data() as FirestoreVaultHeaderDoc;
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    const quotaErr = formatQuotaErrorIfApplicable(err);
    if (quotaErr) throw quotaErr;
    handleFirestoreError(err, OperationType.GET, vaultPath);
  }

  if (!header || header.status === 'cleared' || !header.activeRevision || header.chunkCount === 0) {
    throw new Error('No active cloud vault was found for this username.');
  }

  let verifiedMeta: VaultSummaryMeta;
  try {
    verifiedMeta = await decryptVaultMeta(
      {
        kdfSalt: header.kdfSalt,
        metaIv: header.metaIv,
        wrappedMeta: header.wrappedMeta,
      },
      params.secretKey
    );
  } catch {
    throw new Error('Incorrect encryption key for this cloud vault.');
  }

  throwIfAborted(params.signal);

  const isStreamingV2 = header.activeRevision.startsWith('rev2_');
  let restoredSnapshot: VaultWorkspaceSnapshot;

  const emitDownloadProgress = createProgressThrottler(params.onProgress, 140);

  if (isStreamingV2) {
    const kdfSaltBytes = base64ToUint8(header.kdfSalt);
    const dataIvBytes = base64ToUint8(header.dataIv);
    const aesKey = await deriveVaultAesKey(params.secretKey, kdfSaltBytes);
    const assembler = new VaultV2StreamAssembler();
    const totalChunks = header.chunkCount;
    const downloadStartedAt = Date.now();
    const totalExpectedBytes = header.totalCipherBytes || verifiedMeta.totalPlainBytes || 0;

    // Sliding-window parallel download + ordered flush keeps pipes full and peak RAM tiny
    const readyMap = new Map<number, Uint8Array>();
    let nextToFlush = 0;
    let downloadedCount = 0;
    let downloadedBytes = 0;
    let downloadAbortedOrFailed = false;
    const lookaheadWaiters: Array<() => void> = [];

    const wakeWaiters = () => {
      while (lookaheadWaiters.length > 0) {
        lookaheadWaiters.shift()?.();
      }
    };

    const onAbortSignal = () => {
      downloadAbortedOrFailed = true;
      wakeWaiters();
    };
    params.signal?.addEventListener('abort', onAbortSignal, { once: true });

    const flushOrdered = () => {
      while (readyMap.has(nextToFlush)) {
        const slice = readyMap.get(nextToFlush)!;
        readyMap.delete(nextToFlush);
        assembler.push(slice);
        nextToFlush += 1;
      }
      wakeWaiters();
    };

    const waitForLookaheadRoom = async (idx: number) => {
      while (!downloadAbortedOrFailed && idx - nextToFlush >= DOWNLOAD_MAX_LOOKAHEAD) {
        throwIfAborted(params.signal);
        await new Promise<void>((resolve) => {
          lookaheadWaiters.push(resolve);
        });
      }
    };

    try {
      await runConcurrentIndices(
        totalChunks,
        DOWNLOAD_PARALLEL,
        async (idx) => {
          try {
            await waitForLookaheadRoom(idx);
            if (downloadAbortedOrFailed) return;
            throwIfAborted(params.signal);

            const chunkId = `${header!.activeRevision}_${idx}`;
            const chunkPath = `${vaultPath}/chunks/${chunkId}`;
            let snap;
            try {
              snap = await retryTransient(
                () =>
                  raceWithAbortAndTimeout(getDoc(doc(db, 'vaults', vaultId, 'chunks', chunkId)), {
                    signal: params.signal,
                    timeoutMs: CHUNK_READ_TIMEOUT_MS,
                    timeoutMessage: 'Cloud download slice timed out after 30s.',
                  }),
                { maxAttempts: 3, baseDelayMs: 350, signal: params.signal }
              );
            } catch (err) {
              if (params.signal?.aborted) {
                throw new Error(
                  'Cloud Vault operation was cancelled. Your previous saved vault is untouched.'
                );
              }
              const quotaErr = formatQuotaErrorIfApplicable(err);
              if (quotaErr) throw quotaErr;
              handleFirestoreError(err, OperationType.GET, chunkPath);
            }

            if (!snap || !snap.exists()) {
              throw new Error(`Missing encrypted slice ${idx} in vault revision.`);
            }
            const rawData = snap.data() as { dataBytes?: unknown; dataB64?: string };
            const cipherBytes =
              toExactUint8Array(rawData.dataBytes) ??
              (typeof rawData.dataB64 === 'string' ? base64ToUint8(rawData.dataB64) : null);
            if (!cipherBytes) {
              throw new Error(`Corrupted encrypted slice ${idx} in vault revision.`);
            }

            let plainSlice: Uint8Array;
            try {
              plainSlice = await decryptVaultV2Chunk({
                aesKey,
                baseIv: dataIvBytes,
                cipherBytes,
                vaultId,
                revision: header!.activeRevision,
                index: idx,
                totalChunks,
              });
            } catch {
              throw new Error(
                `Failed to authenticate slice ${idx}. Key mismatch or corrupted chunk.`
              );
            }

            readyMap.set(idx, plainSlice);
            flushOrdered();

            downloadedCount += 1;
            downloadedBytes += cipherBytes.byteLength;
            const pct = 15 + Math.round((downloadedCount / totalChunks) * 80);
            const stats =
              totalExpectedBytes > 0
                ? formatTransferStats(
                    downloadedBytes,
                    totalExpectedBytes,
                    Date.now() - downloadStartedAt
                  )
                : '';
            emitDownloadProgress(
              {
                phase: 'downloading',
                percent: pct,
                detail: `Downloaded ${downloadedCount}/${totalChunks} slices${stats ? ` · ${stats}` : ''}...`,
              },
              downloadedCount === totalChunks
            );
          } catch (err) {
            downloadAbortedOrFailed = true;
            wakeWaiters();
            throw err;
          }
        },
        params.signal
      );
    } finally {
      params.signal?.removeEventListener('abort', onAbortSignal);
      wakeWaiters();
    }

    flushOrdered();

    emitDownloadProgress(
      {
        phase: 'decrypting',
        percent: 97,
        detail: 'Finalizing workspace files...',
      },
      true
    );

    restoredSnapshot = assembler.finish();
  } else {
    // Legacy v1 (monolithic zlib + AES-GCM stored in base64 chunks) backward compatibility
    const chunksB64: string[] = new Array(header.chunkCount);
    for (let start = 0; start < header.chunkCount; start += DOWNLOAD_PARALLEL) {
      throwIfAborted(params.signal);

      const end = Math.min(start + DOWNLOAD_PARALLEL, header.chunkCount);
      const indices = Array.from({ length: end - start }, (_, i) => start + i);

      const snaps = await Promise.all(
        indices.map(async (idx) => {
          const chunkId = `${header!.activeRevision}_${idx}`;
          const chunkPath = `${vaultPath}/chunks/${chunkId}`;
          try {
            return await getDoc(doc(db, 'vaults', vaultId, 'chunks', chunkId));
          } catch (err) {
            const quotaErr = formatQuotaErrorIfApplicable(err);
            if (quotaErr) throw quotaErr;
            handleFirestoreError(err, OperationType.GET, chunkPath);
          }
        })
      );

      for (let k = 0; k < snaps.length; k++) {
        const snap = snaps[k];
        if (!snap || !snap.exists()) {
          throw new Error(`Missing encrypted chunk ${start + k} in vault revision.`);
        }
        chunksB64[start + k] = (snap.data() as { dataB64: string }).dataB64;
      }

      const pct = 18 + Math.round((end / header.chunkCount) * 62);
      params.onProgress?.({
        phase: 'downloading',
        percent: pct,
        detail: `Downloaded encrypted slice ${end} of ${header.chunkCount}...`,
      });
    }

    params.onProgress?.({
      phase: 'decrypting',
      percent: 88,
      detail: 'Decrypting and unpacking files locally...',
    });

    try {
      const decrypted = await decryptVaultPayload(
        {
          kdfSalt: header.kdfSalt,
          metaIv: header.metaIv,
          wrappedMeta: header.wrappedMeta,
          dataIv: header.dataIv,
          chunksB64,
        },
        params.secretKey
      );
      verifiedMeta = decrypted.meta;
      restoredSnapshot = decrypted.snapshot;
    } catch {
      throw new Error('Failed to decrypt vault payload. Key mismatch or corrupted chunk.');
    }
  }

  const fileUrlMap = new Map<string, string>();
  const restoredFiles: WorkspaceFile[] = restoredSnapshot.files.map((entry) => {
    const mimeType = entry.meta.mimeType || getMimeType(entry.meta.name);
    const blobUrl = URL.createObjectURL(
      createSafePreviewBlob(entry.data, entry.meta.name, mimeType)
    );
    fileUrlMap.set(entry.meta.id, blobUrl);

    return {
      id: entry.meta.id,
      name: entry.meta.name,
      path: entry.meta.path,
      folderPath: entry.meta.folderPath,
      extension: entry.meta.extension,
      size: entry.data.byteLength,
      compressedSize: entry.meta.compressedSize,
      category: entry.meta.category,
      mimeType,
      lastModified: entry.meta.lastModified,
      data: entry.data,
      blobUrl,
      originalData: entry.originalData,
      originalSize: entry.meta.originalSize,
      enhancedPreset: entry.meta.enhancedPreset,
    };
  });

  const restoredSlides: SlideItem[] = restoredSnapshot.studio.slides
    .filter((s) => fileUrlMap.has(s.fileId))
    .map((s) => ({
      id: s.id,
      fileId: s.fileId,
      name: s.name,
      url: fileUrlMap.get(s.fileId)!,
      duration: s.duration,
      transition: s.transition,
      caption: s.caption,
      width: s.width,
      height: s.height,
      luminance: s.luminance,
    }));

  let restoredAudio: AudioTrack | null = null;
  if (restoredSnapshot.studio.audio) {
    const audioMeta = restoredSnapshot.studio.audio;
    const audioSource =
      audioMeta.data.byteOffset === 0 &&
      audioMeta.data.byteLength === audioMeta.data.buffer.byteLength
        ? (audioMeta.data.buffer as ArrayBuffer)
        : audioMeta.data.slice().buffer;
    const audioUrl = URL.createObjectURL(new Blob([audioSource], { type: audioMeta.mimeType }));
    restoredAudio = {
      id: `vault-audio-${Date.now()}`,
      name: audioMeta.name,
      mimeType: audioMeta.mimeType,
      size: audioMeta.data.byteLength,
      data: audioMeta.data,
      url: audioUrl,
    };
  }

  params.onProgress?.({
    phase: 'decrypting',
    percent: 100,
    detail: 'Workspace restored cleanly.',
  });

  return {
    vaultId,
    normalizedUsername: normalizeVaultUsername(params.username),
    meta: verifiedMeta,
    files: restoredFiles,
    explicitFolders: restoredSnapshot.explicitFolders,
    studio: {
      title: restoredSnapshot.studio.title,
      templateId: restoredSnapshot.studio.templateId,
      aspectRatio: restoredSnapshot.studio.aspectRatio,
      musicVolume: restoredSnapshot.studio.musicVolume,
      slides: restoredSlides,
      audioTrack: restoredAudio,
    },
  };
}

export async function clearCloudVaultContents(params: {
  username: string;
  secretKey: string;
}): Promise<void> {
  const check = validateVaultCredentials(params.username, params.secretKey);
  if (!check.valid) {
    throw new Error(check.reason || 'Invalid vault credentials.');
  }

  const ownerUid = requireSignedInUid();
  const vaultId = await deriveVaultId(check.normalizedUsername, ownerUid);
  const vaultPath = `vaults/${vaultId}`;
  const vaultRef = doc(db, 'vaults', vaultId);

  let existingHeader: FirestoreVaultHeaderDoc | null = null;
  try {
    const snap = await getDoc(vaultRef);
    if (snap.exists()) {
      existingHeader = snap.data() as FirestoreVaultHeaderDoc;
    }
  } catch (err) {
    const quotaErr = formatQuotaErrorIfApplicable(err);
    if (quotaErr) throw quotaErr;
    handleFirestoreError(err, OperationType.GET, vaultPath);
  }

  if (!existingHeader) {
    throw new Error('No cloud vault exists for this username.');
  }

  const lastWriteProof = await deriveWriteProof(
    vaultId,
    existingHeader.writeNonce,
    params.secretKey
  );
  const nextWriteNonce = randomHex(16);
  const nextWriteProof = await deriveWriteProof(vaultId, nextWriteNonce, params.secretKey);
  const nextWriteProofHash = await sha256Hex(nextWriteProof);

  try {
    await raceWithAbortAndTimeout(
      updateDoc(vaultRef, {
        writeNonce: nextWriteNonce,
        writeProofHash: nextWriteProofHash,
        lastWriteProof,
        status: 'cleared',
        kdfSalt: '',
        metaIv: '',
        wrappedMeta: '',
        dataIv: '',
        activeRevision: '',
        chunkCount: 0,
        totalCipherBytes: 0,
        pendingRevision: '',
        pendingChunkCount: 0,
        pendingBatchTokenHash: '',
        pendingKdfSalt: '',
        pendingMetaIv: '',
        pendingWrappedMeta: '',
        pendingDataIv: '',
        pendingTotalCipherBytes: 0,
        updatedAt: serverTimestamp(),
      }),
      {
        timeoutMs: HEADER_OP_TIMEOUT_MS,
        timeoutMessage: WRITE_STALL_MESSAGE,
      }
    );
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isPermissionDeniedError(err)) {
      throw new Error('Incorrect encryption key. Cannot clear another user’s vault.');
    }
    const quotaErr = formatQuotaErrorIfApplicable(err);
    if (quotaErr) throw quotaErr;
    handleFirestoreError(err, OperationType.UPDATE, vaultPath);
  }

  // Delete previously active and staged chunks so cleared vaults free up Firestore storage
  if (existingHeader.activeRevision && existingHeader.chunkCount > 0) {
    await deleteRevisionChunks(vaultId, existingHeader.activeRevision, existingHeader.chunkCount);
  }
  if (existingHeader.pendingRevision && existingHeader.pendingChunkCount > 0) {
    await deleteRevisionChunks(vaultId, existingHeader.pendingRevision, existingHeader.pendingChunkCount);
  }
}
