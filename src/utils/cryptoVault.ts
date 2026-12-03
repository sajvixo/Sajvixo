import { unzlibSync, zlibSync } from 'fflate';
import type {
  AspectRatio,
  EnhancePreset,
  MediaCategory,
  SlideshowTemplateId,
  SlideTransition,
} from '../types/workspace';

export const CHUNK_RAW_BYTES = 700_000;
export const MAX_VAULT_CHUNKS = 150;
export const MAX_VAULT_CIPHER_BYTES = CHUNK_RAW_BYTES * MAX_VAULT_CHUNKS; // 105 MB ciphertext (~100.1 MiB)
export const PBKDF2_ITERATIONS = 250_000;

const ENVELOPE_MAGIC = [0x53, 0x56, 0x58, 0x31] as const; // "SVX1"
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
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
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
  if (secretKey.length < 8) {
    return {
      valid: false,
      normalizedUsername,
      reason: 'Encryption key must be at least 8 characters long.',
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
  const raw = randomBytes(16);
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let chunk = '';
    for (let c = 0; c < 4; c++) {
      const idx = raw[g * 4 + c] % KEY_ALPHABET.length;
      chunk += KEY_ALPHABET[idx];
    }
    groups.push(chunk);
  }
  return `SVX-${groups.join('-')}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await getCrypto().subtle.digest('SHA-256', toArrayBuffer(encoded));
  return bytesToHex(new Uint8Array(digest));
}

export async function deriveVaultId(rawUsername: string): Promise<string> {
  const normalized = normalizeVaultUsername(rawUsername);
  return sha256Hex(`sajvixo:vault:id:v1:${normalized}`);
}

export async function deriveWriteProof(
  vaultId: string,
  writeNonce: string,
  secretKey: string
): Promise<string> {
  return sha256Hex(`sajvixo:write:v1:${vaultId}:${writeNonce}:${secretKey}`);
}

async function deriveAesKey(secretKey: string, saltBytes: Uint8Array): Promise<CryptoKey> {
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

  const aesKey = await deriveAesKey(secretKey, kdfSaltBytes);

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

  const aesKey = await deriveAesKey(secretKey, kdfSaltBytes);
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

  const aesKey = await deriveAesKey(secretKey, kdfSaltBytes);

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
