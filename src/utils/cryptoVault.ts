import { unzlibSync, zlibSync } from 'fflate';
import type {
  AspectRatio,
  EnhancePreset,
  MediaCategory,
  SlideshowTemplateId,
  SlideTransition,
} from '../types/workspace';

export const CHUNK_RAW_BYTES = 900_000;
export const MAX_VAULT_CHUNKS = 1_800;
export const MAX_VAULT_CIPHER_BYTES = 1_610_612_736; // 1.50 GB (1.5 GiB)
export const SPARK_FREE_TIER_BYTES = 1_073_741_824; // 1.00 GB Firebase Spark free tier reference
export const PBKDF2_ITERATIONS = 250_000;

const ENVELOPE_MAGIC = [0x53, 0x56, 0x58, 0x31] as const; // "SVX1"
const ENVELOPE_V2_MAGIC = [0x53, 0x56, 0x58, 0x32] as const; // "SVX2"
const CHUNK_FLAG_RAW = 0x00;
const CHUNK_FLAG_ZLIB = 0x01;
const USERNAME_REGEX = /^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$/;
const KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface VaultPackedFileMeta {
  id: string;
  name: string;
  path: string;
  folderPath: string;
  extension: string;
  size: number;
  compressedSize?: number;
  category: MediaCategory;
  mimeType: string;
  lastModified: number;
  enhancedPreset?: EnhancePreset;
  originalSize?: number;
  dataByteLength: number;
  originalByteLength: number;
}

export interface VaultPackedSlideMeta {
  id: string;
  fileId: string;
  name: string;
  duration: number;
  transition: SlideTransition;
  caption?: string;
  width?: number;
  height?: number;
  luminance?: number;
}

export interface VaultWorkspaceFileEntry {
  meta: VaultPackedFileMeta;
  data: Uint8Array;
  originalData?: Uint8Array;
}

export interface VaultWorkspaceSnapshot {
  version: 1;
  explicitFolders: string[];
  files: VaultWorkspaceFileEntry[];
  studio: {
    title: string;
    templateId: SlideshowTemplateId;
    aspectRatio: AspectRatio;
    musicVolume: number;
    slides: VaultPackedSlideMeta[];
    audio?: {
      name: string;
      mimeType: string;
      size: number;
      data: Uint8Array;
    };
  };
}

export interface VaultSummaryMeta {
  fileCount: number;
  folderCount: number;
  slideCount: number;
  totalPlainBytes: number;
  studioTitle: string;
  savedAt: number;
  compactMode: boolean;
}

export interface EncryptedVaultBundle {
  kdfSalt: string;
  metaIv: string;
  wrappedMeta: string;
  dataIv: string;
  chunksB64: string[];
  totalCipherBytes: number;
  compressedPlainBytes: number;
}

function getCrypto(): Crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto;
  }
  throw new Error('Web Crypto API is unavailable in this browser.');
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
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

const PRECOMPRESSED_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'jfif',
  'png',
  'webp',
  'gif',
  'avif',
  'heic',
  'heif',
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mkv',
  'avi',
  'mp3',
  'm4a',
  'aac',
  'ogg',
  'opus',
  'flac',
  'zip',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'pdf',
  'woff',
  'woff2',
]);

export function isExtensionPrecompressed(extension: string, mimeType?: string): boolean {
  const ext = extension.toLowerCase().replace(/^\./, '');
  if (PRECOMPRESSED_EXTENSIONS.has(ext)) return true;
  if (!mimeType) return false;
  const m = mimeType.toLowerCase();
  return (
    m === 'image/jpeg' ||
    m === 'image/png' ||
    m === 'image/webp' ||
    m === 'image/gif' ||
    m === 'image/avif' ||
    m.startsWith('video/') ||
    m === 'audio/mpeg' ||
    m === 'audio/mp4' ||
    m === 'audio/aac' ||
    m === 'audio/ogg' ||
    m === 'application/pdf' ||
    m === 'application/zip'
  );
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    const sliceLen = 8192;
    let binary = '';
    for (let i = 0; i < bytes.length; i += sliceLen) {
      const slice = bytes.subarray(i, Math.min(i + sliceLen, bytes.length));
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

export function base64ToUint8(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  getCrypto().getRandomValues(out);
  return out;
}

export function randomHex(byteLength: number): string {
  return bytesToHex(randomBytes(byteLength));
}

export function normalizeVaultUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateVaultCredentials(
  rawUsername: string,
  secretKey: string
): { valid: boolean; normalizedUsername: string; reason?: string } {
  const normalizedUsername = normalizeVaultUsername(rawUsername);
  if (normalizedUsername.length < 3 || normalizedUsername.length > 64) {
    return {
      valid: false,
      normalizedUsername,
      reason: 'Vault username must be between 3 and 64 characters.',
    };
  }
  if (!USERNAME_REGEX.test(normalizedUsername)) {
    return {
      valid: false,
      normalizedUsername,
      reason:
        'Use lowercase letters, numbers, dots, underscores, or hyphens (start and end with letter/number).',
    };
  }
  if (secretKey.length < 12) {
    return {
      valid: false,
      normalizedUsername,
      reason: 'Encryption key must be at least 12 characters long (or click Generate Strong Key).',
    };
  }
  if (secretKey.length > 256) {
    return {
      valid: false,
      normalizedUsername,
      reason: 'Encryption key cannot exceed 256 characters.',
    };
  }
  return { valid: true, normalizedUsername };
}

export function generateStrongVaultKey(): string {
  const alphabetLen = KEY_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen;
  const chars: string[] = [];
  while (chars.length < 16) {
    const batch = randomBytes(32);
    for (let i = 0; i < batch.length && chars.length < 16; i++) {
      if (batch[i] < maxUnbiased) {
        chars.push(KEY_ALPHABET[batch[i] % alphabetLen]);
      }
    }
  }
  const groups = [
    chars.slice(0, 4).join(''),
    chars.slice(4, 8).join(''),
    chars.slice(8, 12).join(''),
    chars.slice(12, 16).join(''),
  ];
  return `SVX-${groups.join('-')}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await getCrypto().subtle.digest('SHA-256', toArrayBuffer(encoded));
  return bytesToHex(new Uint8Array(digest));
}

export async function deriveVaultId(rawUsername: string, ownerUid?: string): Promise<string> {
  const normalized = normalizeVaultUsername(rawUsername);
  if (ownerUid) {
    return sha256Hex(`sajvixo:vault:id:v2:${ownerUid}:${normalized}`);
  }
  return sha256Hex(`sajvixo:vault:id:v1:${normalized}`);
}

/**
 * Derives a one-time write-ownership proof using PBKDF2-SHA-256 (250,000 iterations)
 * so stored writeProofHash digests never allow fast offline SHA-256 passphrase guessing.
 */
export async function deriveWriteProof(
  vaultId: string,
  writeNonce: string,
  secretKey: string
): Promise<string> {
  const subtle = getCrypto().subtle;
  const encoder = new TextEncoder();
  const salt = encoder.encode(`sajvixo:write:v2:${vaultId}:${writeNonce}`);
  const keyMaterial = await subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(secretKey)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

export async function deriveVaultAesKey(
  secretKey: string,
  saltBytes: Uint8Array
): Promise<CryptoKey> {
  const subtle = getCrypto().subtle;
  const keyMaterial = await subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(secretKey)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export function packWorkspaceEnvelope(snapshot: VaultWorkspaceSnapshot): Uint8Array {
  const headerPayload = {
    version: 1 as const,
    explicitFolders: snapshot.explicitFolders,
    files: snapshot.files.map((entry) => ({
      ...entry.meta,
      dataByteLength: entry.data.byteLength,
      originalByteLength: entry.originalData?.byteLength ?? 0,
    })),
    studio: {
      title: snapshot.studio.title,
      templateId: snapshot.studio.templateId,
      aspectRatio: snapshot.studio.aspectRatio,
      musicVolume: snapshot.studio.musicVolume,
      slides: snapshot.studio.slides,
      audio: snapshot.studio.audio
        ? {
            name: snapshot.studio.audio.name,
            mimeType: snapshot.studio.audio.mimeType,
            size: snapshot.studio.audio.data.byteLength,
          }
        : undefined,
    },
  };

  const headerBytes = new TextEncoder().encode(JSON.stringify(headerPayload));
  let binaryTotal = 0;
  for (const entry of snapshot.files) {
    binaryTotal += entry.data.byteLength + (entry.originalData?.byteLength ?? 0);
  }
  if (snapshot.studio.audio) {
    binaryTotal += snapshot.studio.audio.data.byteLength;
  }

  const envelope = new Uint8Array(8 + headerBytes.byteLength + binaryTotal);
  envelope[0] = ENVELOPE_MAGIC[0];
  envelope[1] = ENVELOPE_MAGIC[1];
  envelope[2] = ENVELOPE_MAGIC[2];
  envelope[3] = ENVELOPE_MAGIC[3];

  const view = new DataView(envelope.buffer);
  view.setUint32(4, headerBytes.byteLength, false);
  envelope.set(headerBytes, 8);

  let offset = 8 + headerBytes.byteLength;
  for (const entry of snapshot.files) {
    envelope.set(entry.data, offset);
    offset += entry.data.byteLength;
    if (entry.originalData && entry.originalData.byteLength > 0) {
      envelope.set(entry.originalData, offset);
      offset += entry.originalData.byteLength;
    }
  }

  if (snapshot.studio.audio) {
    envelope.set(snapshot.studio.audio.data, offset);
  }

  const compressionLevel = envelope.byteLength > 8 * 1024 * 1024 ? 1 : 6;
  return zlibSync(envelope, { level: compressionLevel });
}

export function unpackWorkspaceEnvelope(compressedBytes: Uint8Array): VaultWorkspaceSnapshot {
  const envelope = unzlibSync(compressedBytes);
  if (
    envelope.byteLength < 8 ||
    envelope[0] !== ENVELOPE_MAGIC[0] ||
    envelope[1] !== ENVELOPE_MAGIC[1] ||
    envelope[2] !== ENVELOPE_MAGIC[2] ||
    envelope[3] !== ENVELOPE_MAGIC[3]
  ) {
    throw new Error('Corrupted or incompatible cloud vault payload.');
  }

  const view = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength);
  const headerLen = view.getUint32(4, false);
  if (8 + headerLen > envelope.byteLength) {
    throw new Error('Truncated cloud vault header.');
  }

  const headerJson = new TextDecoder().decode(envelope.subarray(8, 8 + headerLen));
  const parsed = JSON.parse(headerJson) as {
    version: 1;
    explicitFolders: string[];
    files: VaultPackedFileMeta[];
    studio: {
      title: string;
      templateId: SlideshowTemplateId;
      aspectRatio: AspectRatio;
      musicVolume: number;
      slides: VaultPackedSlideMeta[];
      audio?: { name: string; mimeType: string; size: number };
    };
  };

  let offset = 8 + headerLen;
  const files: VaultWorkspaceFileEntry[] = parsed.files.map((meta) => {
    const dataEnd = offset + meta.dataByteLength;
    const data = envelope.slice(offset, dataEnd);
    offset = dataEnd;

    let originalData: Uint8Array | undefined;
    if (meta.originalByteLength > 0) {
      const origEnd = offset + meta.originalByteLength;
      originalData = envelope.slice(offset, origEnd);
      offset = origEnd;
    }

    return { meta, data, originalData };
  });

  let studioAudio: VaultWorkspaceSnapshot['studio']['audio'];
  if (parsed.studio.audio) {
    const audioData = envelope.slice(offset, offset + parsed.studio.audio.size);
    studioAudio = {
      name: parsed.studio.audio.name,
      mimeType: parsed.studio.audio.mimeType,
      size: audioData.byteLength,
      data: audioData,
    };
  }

  return {
    version: 1,
    explicitFolders: parsed.explicitFolders ?? [],
    files,
    studio: {
      title: parsed.studio.title || 'Atelier Monograph',
      templateId: parsed.studio.templateId || 'cinematic-memories',
      aspectRatio: parsed.studio.aspectRatio || '16:9',
      musicVolume:
        typeof parsed.studio.musicVolume === 'number' ? parsed.studio.musicVolume : 0.8,
      slides: parsed.studio.slides ?? [],
      audio: studioAudio,
    },
  };
}

export function splitCiphertextIntoChunks(
  cipherBytes: Uint8Array,
  chunkSize = CHUNK_RAW_BYTES
): string[] {
  if (cipherBytes.byteLength === 0) return [];
  const chunks: string[] = [];
  for (let offset = 0; offset < cipherBytes.byteLength; offset += chunkSize) {
    const slice = cipherBytes.subarray(
      offset,
      Math.min(offset + chunkSize, cipherBytes.byteLength)
    );
    chunks.push(uint8ToBase64(slice));
  }
  return chunks;
}

export function reassembleChunksToCiphertext(chunksB64: string[]): Uint8Array {
  const decoded = chunksB64.map((b64) => base64ToUint8(b64));
  const totalLen = decoded.reduce((sum, arr) => sum + arr.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of decoded) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  return combined;
}

export async function encryptVaultPayload(
  snapshot: VaultWorkspaceSnapshot,
  summaryMeta: VaultSummaryMeta,
  secretKey: string
): Promise<EncryptedVaultBundle> {
  const subtle = getCrypto().subtle;
  const kdfSaltBytes = randomBytes(16);
  const metaIvBytes = randomBytes(12);
  const dataIvBytes = randomBytes(12);

  const aesKey = await deriveVaultAesKey(secretKey, kdfSaltBytes);

  const compressedPlain = packWorkspaceEnvelope(snapshot);
  const dataCipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(dataIvBytes) },
    aesKey,
    toArrayBuffer(compressedPlain)
  );
  const dataCipherBytes = new Uint8Array(dataCipherBuf);

  const metaPlainBytes = new TextEncoder().encode(JSON.stringify(summaryMeta));
  const metaCipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(metaIvBytes) },
    aesKey,
    toArrayBuffer(metaPlainBytes)
  );

  const chunksB64 = splitCiphertextIntoChunks(dataCipherBytes);

  return {
    kdfSalt: uint8ToBase64(kdfSaltBytes),
    metaIv: uint8ToBase64(metaIvBytes),
    wrappedMeta: uint8ToBase64(new Uint8Array(metaCipherBuf)),
    dataIv: uint8ToBase64(dataIvBytes),
    chunksB64,
    totalCipherBytes: dataCipherBytes.byteLength,
    compressedPlainBytes: compressedPlain.byteLength,
  };
}

export async function decryptVaultMeta(
  header: { kdfSalt: string; metaIv: string; wrappedMeta: string },
  secretKey: string
): Promise<VaultSummaryMeta> {
  const subtle = getCrypto().subtle;
  const kdfSaltBytes = base64ToUint8(header.kdfSalt);
  const metaIvBytes = base64ToUint8(header.metaIv);
  const wrappedMetaBytes = base64ToUint8(header.wrappedMeta);

  const aesKey = await deriveVaultAesKey(secretKey, kdfSaltBytes);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(metaIvBytes) },
    aesKey,
    toArrayBuffer(wrappedMetaBytes)
  );

  return JSON.parse(new TextDecoder().decode(plainBuf)) as VaultSummaryMeta;
}

export async function decryptVaultPayload(
  bundle: {
    kdfSalt: string;
    metaIv: string;
    wrappedMeta: string;
    dataIv: string;
    chunksB64: string[];
  },
  secretKey: string
): Promise<{ meta: VaultSummaryMeta; snapshot: VaultWorkspaceSnapshot }> {
  const subtle = getCrypto().subtle;
  const kdfSaltBytes = base64ToUint8(bundle.kdfSalt);
  const metaIvBytes = base64ToUint8(bundle.metaIv);
  const wrappedMetaBytes = base64ToUint8(bundle.wrappedMeta);
  const dataIvBytes = base64ToUint8(bundle.dataIv);

  const aesKey = await deriveVaultAesKey(secretKey, kdfSaltBytes);

  const [metaPlainBuf, dataPlainBuf] = await Promise.all([
    subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(metaIvBytes) },
      aesKey,
      toArrayBuffer(wrappedMetaBytes)
    ),
    subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(dataIvBytes) },
      aesKey,
      toArrayBuffer(reassembleChunksToCiphertext(bundle.chunksB64))
    ),
  ]);

  const meta = JSON.parse(new TextDecoder().decode(metaPlainBuf)) as VaultSummaryMeta;
  const snapshot = unpackWorkspaceEnvelope(new Uint8Array(dataPlainBuf));

  return { meta, snapshot };
}

/* ==========================================================================
 * SVX2 Streaming Per-Chunk Zero-Knowledge Encryption (Low Peak RAM, up to 1.5 GB)
 * ========================================================================== */

export async function encryptVaultMetaWithKey(
  summaryMeta: VaultSummaryMeta,
  aesKey: CryptoKey,
  metaIvBytes: Uint8Array
): Promise<string> {
  const metaPlainBytes = new TextEncoder().encode(JSON.stringify(summaryMeta));
  const metaCipherBuf = await getCrypto().subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(metaIvBytes) },
    aesKey,
    toArrayBuffer(metaPlainBytes)
  );
  return uint8ToBase64(new Uint8Array(metaCipherBuf));
}

export function deriveChunkIv(baseIv12: Uint8Array, index: number): Uint8Array {
  if (baseIv12.byteLength !== 12) {
    throw new Error('Base AES-GCM IV must be 12 bytes.');
  }
  const iv = new Uint8Array(12);
  iv.set(baseIv12);
  const view = new DataView(iv.buffer);
  const tail = view.getUint32(8, false);
  view.setUint32(8, (tail ^ (index >>> 0)) >>> 0, false);
  return iv;
}

export function buildChunkAad(
  vaultId: string,
  revision: string,
  index: number,
  totalChunks: number
): Uint8Array {
  return new TextEncoder().encode(`svx2:${vaultId}:${revision}:${index}:${totalChunks}`);
}

function shouldTryDeflateChunk(slice: Uint8Array): boolean {
  if (slice.byteLength < 512) return false;
  // Fast entropy estimate over up to 1024 sampled bytes; skip already-compressed JPG/MP4/PNG/ZIP
  const seen = new Uint8Array(256);
  let unique = 0;
  const stride = Math.max(1, Math.floor(slice.byteLength / 1024));
  let sampled = 0;
  for (let i = 0; i < slice.byteLength && sampled < 1024; i += stride) {
    const b = slice[i];
    if (seen[b] === 0) {
      seen[b] = 1;
      unique += 1;
    }
    sampled += 1;
  }
  return unique < 210;
}

export interface VaultV2StreamPlan {
  totalPlainBytes: number;
  maxCipherBytes: number;
  chunkCount: number;
  chunkSize: number;
  readChunk: (index: number) => Uint8Array;
  readFramedRawChunk: (index: number) => Uint8Array;
  isChunkCompressible: (index: number) => boolean;
}

/**
 * Builds a zero-copy virtual stream layout over all workspace files without allocating
 * a monolithic contiguous buffer (enables 100 MB–1.5 GB uploads without browser OOM).
 */
export function createVaultV2StreamPlan(
  snapshot: VaultWorkspaceSnapshot,
  chunkSize = CHUNK_RAW_BYTES
): VaultV2StreamPlan {
  const headerPayload = {
    version: 2 as const,
    explicitFolders: snapshot.explicitFolders,
    files: snapshot.files.map((entry) => ({
      ...entry.meta,
      dataByteLength: entry.data.byteLength,
      originalByteLength: entry.originalData?.byteLength ?? 0,
    })),
    studio: {
      title: snapshot.studio.title,
      templateId: snapshot.studio.templateId,
      aspectRatio: snapshot.studio.aspectRatio,
      musicVolume: snapshot.studio.musicVolume,
      slides: snapshot.studio.slides,
      audio: snapshot.studio.audio
        ? {
            name: snapshot.studio.audio.name,
            mimeType: snapshot.studio.audio.mimeType,
            size: snapshot.studio.audio.data.byteLength,
          }
        : undefined,
    },
  };

  const headerBytes = new TextEncoder().encode(JSON.stringify(headerPayload));
  const prefix = new Uint8Array(8);
  prefix[0] = ENVELOPE_V2_MAGIC[0];
  prefix[1] = ENVELOPE_V2_MAGIC[1];
  prefix[2] = ENVELOPE_V2_MAGIC[2];
  prefix[3] = ENVELOPE_V2_MAGIC[3];
  new DataView(prefix.buffer).setUint32(4, headerBytes.byteLength, false);

  const segments: Uint8Array[] = [prefix, headerBytes];
  const segmentCompressible: boolean[] = [false, true];
  for (const entry of snapshot.files) {
    const compressible = !isExtensionPrecompressed(entry.meta.extension, entry.meta.mimeType);
    if (entry.data.byteLength > 0) {
      segments.push(entry.data);
      segmentCompressible.push(compressible);
    }
    if (entry.originalData && entry.originalData.byteLength > 0) {
      segments.push(entry.originalData);
      segmentCompressible.push(compressible);
    }
  }
  if (snapshot.studio.audio && snapshot.studio.audio.data.byteLength > 0) {
    const ext = snapshot.studio.audio.name.split('.').pop() || '';
    segments.push(snapshot.studio.audio.data);
    segmentCompressible.push(!isExtensionPrecompressed(ext, snapshot.studio.audio.mimeType));
  }

  const segmentStarts: number[] = new Array(segments.length);
  let totalPlainBytes = 0;
  for (let i = 0; i < segments.length; i++) {
    segmentStarts[i] = totalPlainBytes;
    totalPlainBytes += segments[i].byteLength;
  }

  const chunkCount = Math.max(1, Math.ceil(totalPlainBytes / chunkSize));
  // Each encrypted chunk has 1 flag byte + up to chunkSize plaintext bytes + 16 GCM tag bytes
  const maxCipherBytes = totalPlainBytes + chunkCount * 17;

  const findSegmentIndex = (byteOffset: number): number => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const start = segmentStarts[mid];
      const end = start + segments[mid].byteLength;
      if (byteOffset < start) {
        hi = mid - 1;
      } else if (byteOffset >= end) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return segments.length;
  };

  const fillChunkInto = (index: number, out: Uint8Array, destOffset: number, len: number): void => {
    const startOffset = index * chunkSize;
    let written = 0;
    let segIdx = findSegmentIndex(startOffset);
    let cursor = startOffset;

    while (written < len && segIdx < segments.length) {
      const seg = segments[segIdx];
      const offsetInSeg = cursor - segmentStarts[segIdx];
      const take = Math.min(len - written, seg.byteLength - offsetInSeg);
      out.set(seg.subarray(offsetInSeg, offsetInSeg + take), destOffset + written);
      written += take;
      cursor += take;
      segIdx += 1;
    }
  };

  const isChunkCompressible = (index: number): boolean => {
    if (index < 0 || index >= chunkCount) return false;
    const startOffset = index * chunkSize;
    const len = Math.min(chunkSize, totalPlainBytes - startOffset);
    let compressibleBytes = 0;
    let covered = 0;
    let segIdx = findSegmentIndex(startOffset);
    let cursor = startOffset;

    while (covered < len && segIdx < segments.length) {
      const seg = segments[segIdx];
      const offsetInSeg = cursor - segmentStarts[segIdx];
      const take = Math.min(len - covered, seg.byteLength - offsetInSeg);
      if (segmentCompressible[segIdx]) {
        compressibleBytes += take;
        // Skip scanning further once at least 15% of the chunk is compressible text/raw data
        if (compressibleBytes >= len * 0.15) return true;
      }
      covered += take;
      cursor += take;
      segIdx += 1;
    }
    return false;
  };

  const readChunk = (index: number): Uint8Array => {
    if (index < 0 || index >= chunkCount) {
      throw new RangeError(`Chunk index ${index} out of bounds (0..${chunkCount - 1}).`);
    }
    const startOffset = index * chunkSize;
    const len = Math.min(chunkSize, totalPlainBytes - startOffset);
    const out = new Uint8Array(len);
    fillChunkInto(index, out, 0, len);
    return out;
  };

  const readFramedRawChunk = (index: number): Uint8Array => {
    if (index < 0 || index >= chunkCount) {
      throw new RangeError(`Chunk index ${index} out of bounds (0..${chunkCount - 1}).`);
    }
    const startOffset = index * chunkSize;
    const len = Math.min(chunkSize, totalPlainBytes - startOffset);
    const framed = new Uint8Array(1 + len);
    framed[0] = CHUNK_FLAG_RAW;
    fillChunkInto(index, framed, 1, len);
    return framed;
  };

  return {
    totalPlainBytes,
    maxCipherBytes,
    chunkCount,
    chunkSize,
    readChunk,
    readFramedRawChunk,
    isChunkCompressible,
  };
}

export async function encryptVaultV2Chunk(params: {
  aesKey: CryptoKey;
  baseIv: Uint8Array;
  rawSlice?: Uint8Array;
  preframedRawSlice?: Uint8Array;
  skipCompression?: boolean;
  vaultId: string;
  revision: string;
  index: number;
  totalChunks: number;
}): Promise<Uint8Array> {
  let framed: Uint8Array;

  if (params.preframedRawSlice && params.skipCompression) {
    // Fast single-allocation path for already-compressed JPG/PNG/WebP/MP4/MP3/ZIP chunks
    framed = params.preframedRawSlice;
  } else {
    const rawSlice =
      params.rawSlice ??
      (params.preframedRawSlice ? params.preframedRawSlice.subarray(1) : new Uint8Array(0));
    let flag = CHUNK_FLAG_RAW;
    let body = rawSlice;

    if (!params.skipCompression && shouldTryDeflateChunk(rawSlice)) {
      const deflated = zlibSync(rawSlice, { level: 1 });
      if (deflated.byteLength < rawSlice.byteLength * 0.9) {
        flag = CHUNK_FLAG_ZLIB;
        body = deflated;
      }
    }

    if (flag === CHUNK_FLAG_RAW && params.preframedRawSlice) {
      framed = params.preframedRawSlice;
    } else {
      framed = new Uint8Array(1 + body.byteLength);
      framed[0] = flag;
      framed.set(body, 1);
    }
  }

  const iv = deriveChunkIv(params.baseIv, params.index);
  const aad = buildChunkAad(params.vaultId, params.revision, params.index, params.totalChunks);

  const cipherBuf = await getCrypto().subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    params.aesKey,
    toArrayBuffer(framed)
  );
  return new Uint8Array(cipherBuf);
}

export async function decryptVaultV2Chunk(params: {
  aesKey: CryptoKey;
  baseIv: Uint8Array;
  cipherBytes: Uint8Array;
  vaultId: string;
  revision: string;
  index: number;
  totalChunks: number;
}): Promise<Uint8Array> {
  const iv = deriveChunkIv(params.baseIv, params.index);
  const aad = buildChunkAad(params.vaultId, params.revision, params.index, params.totalChunks);

  const plainBuf = await getCrypto().subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    params.aesKey,
    toArrayBuffer(params.cipherBytes)
  );
  const framed = new Uint8Array(plainBuf);
  if (framed.byteLength < 1) {
    throw new Error(`Decrypted chunk ${params.index} is empty.`);
  }
  const flag = framed[0];
  const body = framed.subarray(1);
  if (flag === CHUNK_FLAG_RAW) {
    return body;
  }
  if (flag === CHUNK_FLAG_ZLIB) {
    return unzlibSync(body);
  }
  throw new Error(`Unsupported chunk compression flag (${flag}) in slice ${params.index}.`);
}

interface ParsedV2Header {
  version: 2;
  explicitFolders: string[];
  files: VaultPackedFileMeta[];
  studio: {
    title: string;
    templateId: SlideshowTemplateId;
    aspectRatio: AspectRatio;
    musicVolume: number;
    slides: VaultPackedSlideMeta[];
    audio?: { name: string; mimeType: string; size: number };
  };
}

/**
 * Incrementally unpacks decrypted SVX2 chunk slices directly into per-file Uint8Arrays
 * so large workspaces (100 MB–1.5 GB) never allocate a duplicate full-archive buffer.
 */
export class VaultV2StreamAssembler {
  private prefixBuf = new Uint8Array(8);
  private prefixFilled = 0;
  private headerBuf: Uint8Array | null = null;
  private headerFilled = 0;
  private header: ParsedV2Header | null = null;

  private targets: Uint8Array[] = [];
  private fileEntries: VaultWorkspaceFileEntry[] = [];
  private audioData: Uint8Array | undefined;
  private targetIdx = 0;
  private targetOffset = 0;

  push(slice: Uint8Array): void {
    let pos = 0;

    // 1) Read 8-byte magic + header length prefix
    if (this.prefixFilled < 8) {
      const take = Math.min(8 - this.prefixFilled, slice.byteLength - pos);
      this.prefixBuf.set(slice.subarray(pos, pos + take), this.prefixFilled);
      this.prefixFilled += take;
      pos += take;

      if (this.prefixFilled === 8) {
        if (
          this.prefixBuf[0] !== ENVELOPE_V2_MAGIC[0] ||
          this.prefixBuf[1] !== ENVELOPE_V2_MAGIC[1] ||
          this.prefixBuf[2] !== ENVELOPE_V2_MAGIC[2] ||
          this.prefixBuf[3] !== ENVELOPE_V2_MAGIC[3]
        ) {
          throw new Error('Corrupted or incompatible v2 cloud vault stream.');
        }
        const headerLen = new DataView(this.prefixBuf.buffer).getUint32(4, false);
        if (headerLen === 0 || headerLen > 64 * 1024 * 1024) {
          throw new Error('Invalid cloud vault header length.');
        }
        this.headerBuf = new Uint8Array(headerLen);
      }
    }

    // 2) Read JSON manifest header
    if (this.header === null && this.headerBuf !== null && pos < slice.byteLength) {
      const take = Math.min(this.headerBuf.byteLength - this.headerFilled, slice.byteLength - pos);
      this.headerBuf.set(slice.subarray(pos, pos + take), this.headerFilled);
      this.headerFilled += take;
      pos += take;

      if (this.headerFilled === this.headerBuf.byteLength) {
        const headerJson = new TextDecoder().decode(this.headerBuf);
        const parsed = JSON.parse(headerJson) as ParsedV2Header;
        this.header = parsed;
        this.headerBuf = null; // Free header bytes immediately

        for (const meta of parsed.files) {
          const data = new Uint8Array(meta.dataByteLength);
          let originalData: Uint8Array | undefined;
          if (meta.dataByteLength > 0) this.targets.push(data);
          if (meta.originalByteLength > 0) {
            originalData = new Uint8Array(meta.originalByteLength);
            this.targets.push(originalData);
          }
          this.fileEntries.push({ meta, data, originalData });
        }

        if (parsed.studio.audio) {
          this.audioData = new Uint8Array(parsed.studio.audio.size);
          if (parsed.studio.audio.size > 0) {
            this.targets.push(this.audioData);
          }
        }
      }
    }

    // 3) Stream binary payload directly into destination file buffers
    while (pos < slice.byteLength) {
      if (this.targetIdx >= this.targets.length) {
        throw new Error('Unexpected trailing bytes in cloud vault stream.');
      }
      const target = this.targets[this.targetIdx];
      const take = Math.min(target.byteLength - this.targetOffset, slice.byteLength - pos);
      target.set(slice.subarray(pos, pos + take), this.targetOffset);
      this.targetOffset += take;
      pos += take;

      if (this.targetOffset === target.byteLength) {
        this.targetIdx += 1;
        this.targetOffset = 0;
      }
    }
  }

  finish(): VaultWorkspaceSnapshot {
    if (!this.header) {
      throw new Error('Incomplete cloud vault stream: missing header.');
    }
    if (this.targetIdx !== this.targets.length || this.targetOffset !== 0) {
      throw new Error('Incomplete cloud vault stream: truncated file payload.');
    }

    return {
      version: 1,
      explicitFolders: this.header.explicitFolders ?? [],
      files: this.fileEntries,
      studio: {
        title: this.header.studio.title || 'Atelier Monograph',
        templateId: this.header.studio.templateId || 'cinematic-memories',
        aspectRatio: this.header.studio.aspectRatio || '16:9',
        musicVolume:
          typeof this.header.studio.musicVolume === 'number'
            ? this.header.studio.musicVolume
            : 0.8,
        slides: this.header.studio.slides ?? [],
        audio:
          this.header.studio.audio && this.audioData
            ? {
                name: this.header.studio.audio.name,
                mimeType: this.header.studio.audio.mimeType,
                size: this.audioData.byteLength,
                data: this.audioData,
              }
            : undefined,
      },
    };
  }
}

