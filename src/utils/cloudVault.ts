import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AspectRatio,
  AudioTrack,
  SlideItem,
  SlideshowTemplateId,
  WorkspaceFile,
} from '../types/workspace';
import { getMimeType } from './archiveSecurity';
import {
  decryptVaultMeta,
  decryptVaultPayload,
  deriveVaultId,
  deriveWriteProof,
  encryptVaultPayload,
  MAX_VAULT_CHUNKS,
  MAX_VAULT_CIPHER_BYTES,
  normalizeVaultUsername,
  randomHex,
  sha256Hex,
  validateVaultCredentials,
  type VaultSummaryMeta,
  type VaultWorkspaceSnapshot,
} from './cryptoVault';

const CHUNKS_PER_BATCH = 6;
export const COMPACT_HEAVY_FILE_BYTES = 15 * 1024 * 1024;

export interface CloudVaultProgress {
  phase: 'packing' | 'encrypting' | 'uploading' | 'downloading' | 'decrypting' | 'finalizing';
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

export function buildVaultSnapshotFromState(params: {
  files: WorkspaceFile[];
  explicitFolders: string[];
  studioTitle: string;
  studioTemplateId: SlideshowTemplateId;
  aspectRatio: AspectRatio;
  musicVolume: number;
  slides: SlideItem[];
  audioTrack: AudioTrack | null;
  compactMode: boolean;
}): {
  snapshot: VaultWorkspaceSnapshot;
  summaryMeta: VaultSummaryMeta;
  skippedHeavyFiles: number;
} {
  let skippedHeavyFiles = 0;

  const eligibleFiles = params.files.filter((f) => {
    if (params.compactMode && f.category !== 'image' && f.size > COMPACT_HEAVY_FILE_BYTES) {
      skippedHeavyFiles += 1;
      return false;
    }
    return true;
  });

  const includedAudio =
    params.audioTrack?.data &&
    (!params.compactMode || params.audioTrack.size <= COMPACT_HEAVY_FILE_BYTES)
      ? {
          name: params.audioTrack.name,
          mimeType: params.audioTrack.mimeType,
          size: params.audioTrack.size,
          data: params.audioTrack.data,
        }
      : undefined;

  const totalPlainBytes = eligibleFiles.reduce((acc, f) => acc + f.data.byteLength, 0);

  const snapshot: VaultWorkspaceSnapshot = {
    version: 1,
    explicitFolders: params.explicitFolders,
    files: eligibleFiles.map((f) => ({
      meta: {
        id: f.id,
        name: f.name,
        path: f.path,
        folderPath: f.folderPath,
        extension: f.extension,
        size: f.size,
        compressedSize: f.compressedSize,
        category: f.category,
        mimeType: f.mimeType,
        lastModified: f.lastModified,
        enhancedPreset: f.enhancedPreset,
        originalSize: f.originalSize,
        dataByteLength: f.data.byteLength,
        // In compact mode, omit original unenhanced pixel backups to fit way more images in cloud
        originalByteLength:
          !params.compactMode && f.originalData ? f.originalData.byteLength : 0,
      },
      data: f.data,
      originalData: params.compactMode ? undefined : f.originalData,
    })),
    studio: {
      title: params.studioTitle,
      templateId: params.studioTemplateId,
      aspectRatio: params.aspectRatio,
      musicVolume: params.musicVolume,
      slides: params.slides.map((s) => ({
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
    fileCount: eligibleFiles.length,
    folderCount: params.explicitFolders.length,
    slideCount: params.slides.length,
    totalPlainBytes,
    studioTitle: params.studioTitle,
    savedAt: Date.now(),
    compactMode: params.compactMode,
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
  compactMode: boolean;
  onProgress?: (p: CloudVaultProgress) => void;
}): Promise<SaveCloudVaultResult> {
  const check = validateVaultCredentials(params.username, params.secretKey);
  if (!check.valid) {
    throw new Error(check.reason || 'Invalid vault credentials.');
  }

  params.onProgress?.({
    phase: 'packing',
    percent: 10,
    detail: 'Compressing workspace files and studio project...',
  });

  const { snapshot, summaryMeta, skippedHeavyFiles } = buildVaultSnapshotFromState(params);

  params.onProgress?.({
    phase: 'encrypting',
    percent: 24,
    detail: 'Encrypting locally with AES-256-GCM...',
  });

  const encrypted = await encryptVaultPayload(snapshot, summaryMeta, params.secretKey);

  if (
    encrypted.totalCipherBytes > MAX_VAULT_CIPHER_BYTES ||
    encrypted.chunksB64.length > MAX_VAULT_CHUNKS
  ) {
    throw new Error(
      `Packed encrypted size is ${(encrypted.totalCipherBytes / (1024 * 1024)).toFixed(1)} MB, which exceeds the ${(MAX_VAULT_CIPHER_BYTES / (1024 * 1024)).toFixed(0)} MB Cloud Vault limit. Enable Compact Mode or remove oversized media files before saving.`
    );
  }

  const vaultId = await deriveVaultId(check.normalizedUsername);
  const vaultPath = `vaults/${vaultId}`;
  const vaultRef = doc(db, 'vaults', vaultId);

  let existingHeader: FirestoreVaultHeaderDoc | null = null;
  try {
    const existingSnap = await getDoc(vaultRef);
    if (existingSnap.exists()) {
      existingHeader = existingSnap.data() as FirestoreVaultHeaderDoc;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, vaultPath);
  }

  const pendingRevision = `rev_${randomHex(10)}`;
  const batchToken = randomHex(24);
  const pendingBatchTokenHash = await sha256Hex(batchToken);

  const stageWriteNonce = randomHex(16);
  const stageWriteProof = await deriveWriteProof(vaultId, stageWriteNonce, params.secretKey);
  const stageWriteProofHash = await sha256Hex(stageWriteProof);

  params.onProgress?.({
    phase: 'uploading',
    percent: 38,
    detail: 'Authenticating vault ownership...',
  });

  if (!existingHeader) {
    try {
      await setDoc(vaultRef, {
        vaultId,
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
        pendingChunkCount: encrypted.chunksB64.length,
        pendingBatchTokenHash,
        pendingKdfSalt: encrypted.kdfSalt,
        pendingMetaIv: encrypted.metaIv,
        pendingWrappedMeta: encrypted.wrappedMeta,
        pendingDataIv: encrypted.dataIv,
        pendingTotalCipherBytes: encrypted.totalCipherBytes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, vaultPath);
    }
  } else {
    const lastWriteProof = await deriveWriteProof(
      vaultId,
      existingHeader.writeNonce,
      params.secretKey
    );
    try {
      await updateDoc(vaultRef, {
        writeNonce: stageWriteNonce,
        writeProofHash: stageWriteProofHash,
        lastWriteProof,
        status: 'pending',
        pendingRevision,
        pendingChunkCount: encrypted.chunksB64.length,
        pendingBatchTokenHash,
        pendingKdfSalt: encrypted.kdfSalt,
        pendingMetaIv: encrypted.metaIv,
        pendingWrappedMeta: encrypted.wrappedMeta,
        pendingDataIv: encrypted.dataIv,
        pendingTotalCipherBytes: encrypted.totalCipherBytes,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        throw new Error(
          'This vault username is already claimed with a different encryption key. Enter its original key to overwrite, or pick a new username.'
        );
      }
      handleFirestoreError(err, OperationType.UPDATE, vaultPath);
    }
  }

  const totalChunks = encrypted.chunksB64.length;
  for (let start = 0; start < totalChunks; start += CHUNKS_PER_BATCH) {
    const end = Math.min(start + CHUNKS_PER_BATCH, totalChunks);
    const batch = writeBatch(db);
    for (let idx = start; idx < end; idx++) {
      const chunkId = `${pendingRevision}_${idx}`;
      const chunkRef = doc(db, 'vaults', vaultId, 'chunks', chunkId);
      batch.set(chunkRef, {
        vaultId,
        revision: pendingRevision,
        index: idx,
        dataB64: encrypted.chunksB64[idx],
        batchToken,
        createdAt: serverTimestamp(),
      });
    }

    const pct = 42 + Math.round((end / totalChunks) * 46);
    params.onProgress?.({
      phase: 'uploading',
      percent: pct,
      detail: `Uploading encrypted slice ${end} of ${totalChunks}...`,
    });

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${vaultPath}/chunks`);
    }
  }

  params.onProgress?.({
    phase: 'finalizing',
    percent: 94,
    detail: 'Committing atomic vault revision...',
  });

  const finalWriteNonce = randomHex(16);
  const finalWriteProof = await deriveWriteProof(vaultId, finalWriteNonce, params.secretKey);
  const finalWriteProofHash = await sha256Hex(finalWriteProof);

  try {
    await updateDoc(vaultRef, {
      writeNonce: finalWriteNonce,
      writeProofHash: finalWriteProofHash,
      lastWriteProof: stageWriteProof,
      status: 'active',
      kdfSalt: encrypted.kdfSalt,
      metaIv: encrypted.metaIv,
      wrappedMeta: encrypted.wrappedMeta,
      dataIv: encrypted.dataIv,
      activeRevision: pendingRevision,
      chunkCount: totalChunks,
      totalCipherBytes: encrypted.totalCipherBytes,
      pendingRevision: '',
      pendingChunkCount: 0,
      pendingBatchTokenHash: '',
      pendingKdfSalt: '',
      pendingMetaIv: '',
      pendingWrappedMeta: '',
      pendingDataIv: '',
      pendingTotalCipherBytes: 0,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, vaultPath);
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
    totalCipherBytes: encrypted.totalCipherBytes,
    skippedHeavyFiles,
  };
}

export async function loadWorkspaceFromCloudVault(params: {
  username: string;
  secretKey: string;
  onProgress?: (p: CloudVaultProgress) => void;
}): Promise<LoadCloudVaultResult> {
  const check = validateVaultCredentials(params.username, params.secretKey);
  if (!check.valid) {
    throw new Error(check.reason || 'Invalid vault credentials.');
  }

  const vaultId = await deriveVaultId(check.normalizedUsername);
  const vaultPath = `vaults/${vaultId}`;
  const vaultRef = doc(db, 'vaults', vaultId);

  params.onProgress?.({
    phase: 'downloading',
    percent: 12,
    detail: 'Locating encrypted cloud vault...',
  });

  let header: FirestoreVaultHeaderDoc | null = null;
  try {
    const snap = await getDoc(vaultRef);
    if (snap.exists()) {
      header = snap.data() as FirestoreVaultHeaderDoc;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, vaultPath);
  }

  if (!header || header.status === 'cleared' || !header.activeRevision || header.chunkCount === 0) {
    throw new Error('No active cloud vault was found for this username.');
  }

  try {
    await decryptVaultMeta(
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

  const chunksB64: string[] = new Array(header.chunkCount);
  const DOWNLOAD_PARALLEL = 8;

  for (let start = 0; start < header.chunkCount; start += DOWNLOAD_PARALLEL) {
    const end = Math.min(start + DOWNLOAD_PARALLEL, header.chunkCount);
    const indices = Array.from({ length: end - start }, (_, i) => start + i);

    const snaps = await Promise.all(
      indices.map(async (idx) => {
        const chunkId = `${header!.activeRevision}_${idx}`;
        const chunkPath = `${vaultPath}/chunks/${chunkId}`;
        try {
          return await getDoc(doc(db, 'vaults', vaultId, 'chunks', chunkId));
        } catch (err) {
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

    const pct = 20 + Math.round((end / header.chunkCount) * 58);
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

  let decrypted: { meta: VaultSummaryMeta; snapshot: VaultWorkspaceSnapshot };
  try {
    decrypted = await decryptVaultPayload(
      {
        kdfSalt: header.kdfSalt,
        metaIv: header.metaIv,
        wrappedMeta: header.wrappedMeta,
        dataIv: header.dataIv,
        chunksB64,
      },
      params.secretKey
    );
  } catch {
    throw new Error('Failed to decrypt vault payload. Key mismatch or corrupted chunk.');
  }

  const fileUrlMap = new Map<string, string>();
  const restoredFiles: WorkspaceFile[] = decrypted.snapshot.files.map((entry) => {
    const copy = new Uint8Array(entry.data.byteLength);
    copy.set(entry.data);
    const mimeType = entry.meta.mimeType || getMimeType(entry.meta.name);
    const blobUrl = URL.createObjectURL(new Blob([copy], { type: mimeType }));
    fileUrlMap.set(entry.meta.id, blobUrl);

    return {
      id: entry.meta.id,
      name: entry.meta.name,
      path: entry.meta.path,
      folderPath: entry.meta.folderPath,
      extension: entry.meta.extension,
      size: entry.meta.size,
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

  const restoredSlides: SlideItem[] = decrypted.snapshot.studio.slides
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
  if (decrypted.snapshot.studio.audio) {
    const audioMeta = decrypted.snapshot.studio.audio;
    const audioCopy = new Uint8Array(audioMeta.data.byteLength);
    audioCopy.set(audioMeta.data);
    const audioUrl = URL.createObjectURL(new Blob([audioCopy], { type: audioMeta.mimeType }));
    restoredAudio = {
      id: `vault-audio-${Date.now()}`,
      name: audioMeta.name,
      mimeType: audioMeta.mimeType,
      size: audioCopy.byteLength,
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
    meta: decrypted.meta,
    files: restoredFiles,
    explicitFolders: decrypted.snapshot.explicitFolders,
    studio: {
      title: decrypted.snapshot.studio.title,
      templateId: decrypted.snapshot.studio.templateId,
      aspectRatio: decrypted.snapshot.studio.aspectRatio,
      musicVolume: decrypted.snapshot.studio.musicVolume,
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

  const vaultId = await deriveVaultId(check.normalizedUsername);
  const vaultPath = `vaults/${vaultId}`;
  const vaultRef = doc(db, 'vaults', vaultId);

  let existingHeader: FirestoreVaultHeaderDoc | null = null;
  try {
    const snap = await getDoc(vaultRef);
    if (snap.exists()) {
      existingHeader = snap.data() as FirestoreVaultHeaderDoc;
    }
  } catch (err) {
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
    await updateDoc(vaultRef, {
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
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      throw new Error('Incorrect encryption key. Cannot clear another user’s vault.');
    }
    handleFirestoreError(err, OperationType.UPDATE, vaultPath);
  }
}
