import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHUNK_RAW_BYTES,
  decryptVaultMeta,
  decryptVaultPayload,
  deriveVaultId,
  deriveWriteProof,
  encryptVaultPayload,
  generateStrongVaultKey,
  MAX_VAULT_CHUNKS,
  MAX_VAULT_CIPHER_BYTES,
  normalizeVaultUsername,
  reassembleChunksToCiphertext,
  splitCiphertextIntoChunks,
  validateVaultCredentials,
  type VaultSummaryMeta,
  type VaultWorkspaceSnapshot,
} from './cryptoVault';

test('validateVaultCredentials enforces safe usernames and key length', () => {
  assert.equal(normalizeVaultUsername('  Rohan.Studio  '), 'rohan.studio');
  assert.equal(validateVaultCredentials('ab', '12345678').valid, false);
  assert.equal(validateVaultCredentials('-bad-', '12345678').valid, false);
  assert.equal(validateVaultCredentials('rohan-studio', 'short').valid, false);
  assert.equal(validateVaultCredentials('rohan-studio', 'SVX-9F3K-82MP-7QWZ').valid, true);
});

test('deriveVaultId and deriveWriteProof are deterministic and domain-separated', async () => {
  const idA = await deriveVaultId('Rohan-Atelier');
  const idB = await deriveVaultId('rohan-atelier');
  const idOther = await deriveVaultId('rohan-atelier-2');
  assert.equal(idA.length, 64);
  assert.equal(idA, idB);
  assert.notEqual(idA, idOther);

  const proof1 = await deriveWriteProof(idA, 'a'.repeat(32), 'secret-key-123');
  const proof2 = await deriveWriteProof(idA, 'b'.repeat(32), 'secret-key-123');
  assert.equal(proof1.length, 64);
  assert.notEqual(proof1, proof2);
});

test('generateStrongVaultKey returns formatted SVX key with high entropy', () => {
  const k1 = generateStrongVaultKey();
  const k2 = generateStrongVaultKey();
  assert.match(k1, /^SVX-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.notEqual(k1, k2);
});

test('encryptVaultPayload and decryptVaultPayload preserve files, originals, and studio state; wrong key rejects', async () => {
  const samplePixels = new Uint8Array(1024).map((_, i) => (i * 17) % 256);
  const originalPixels = new Uint8Array(1024).map((_, i) => (i * 7) % 256);
  const audioBytes = new Uint8Array(256).map((_, i) => i % 256);

  const snapshot: VaultWorkspaceSnapshot = {
    version: 1,
    explicitFolders: ['trip-photos', 'trip-photos/day-1'],
    files: [
      {
        meta: {
          id: 'file-1',
          name: 'sunset.jpg',
          path: 'trip-photos/day-1/sunset.jpg',
          folderPath: 'trip-photos/day-1',
          extension: 'jpg',
          size: samplePixels.byteLength,
          category: 'image',
          mimeType: 'image/jpeg',
          lastModified: 1700000000000,
          enhancedPreset: 'natural',
          originalSize: originalPixels.byteLength,
          dataByteLength: samplePixels.byteLength,
          originalByteLength: originalPixels.byteLength,
        },
        data: samplePixels,
        originalData: originalPixels,
      },
    ],
    studio: {
      title: 'Goa Golden Hour',
      templateId: 'travel-diary',
      aspectRatio: '9:16',
      musicVolume: 0.75,
      slides: [
        {
          id: 'slide-1',
          fileId: 'file-1',
          name: 'sunset.jpg',
          duration: 4,
          transition: 'zoom',
          caption: 'Sunset Beach',
        },
      ],
      audio: {
        name: 'ambient.mp3',
        mimeType: 'audio/mpeg',
        size: audioBytes.byteLength,
        data: audioBytes,
      },
    },
  };

  const summary: VaultSummaryMeta = {
    fileCount: 1,
    folderCount: 2,
    slideCount: 1,
    totalPlainBytes: samplePixels.byteLength,
    studioTitle: 'Goa Golden Hour',
    savedAt: 1700000000000,
    compactMode: false,
  };

  const secret = 'my-super-secret-passphrase-99';
  const encrypted = await encryptVaultPayload(snapshot, summary, secret);
  assert.ok(encrypted.chunksB64.length >= 1);

  const decodedMeta = await decryptVaultMeta(
    {
      kdfSalt: encrypted.kdfSalt,
      metaIv: encrypted.metaIv,
      wrappedMeta: encrypted.wrappedMeta,
    },
    secret
  );
  assert.equal(decodedMeta.studioTitle, 'Goa Golden Hour');
  assert.equal(decodedMeta.fileCount, 1);

  const restored = await decryptVaultPayload(encrypted, secret);
  assert.equal(restored.snapshot.explicitFolders.length, 2);
  assert.equal(restored.snapshot.files[0].meta.enhancedPreset, 'natural');
  assert.deepEqual(restored.snapshot.files[0].data, samplePixels);
  assert.deepEqual(restored.snapshot.files[0].originalData, originalPixels);
  assert.equal(restored.snapshot.studio.aspectRatio, '9:16');
  assert.deepEqual(restored.snapshot.studio.audio?.data, audioBytes);

  await assert.rejects(() => decryptVaultPayload(encrypted, 'wrong-key-attempt'));
});

test('splitCiphertextIntoChunks and reassembleChunksToCiphertext round-trip across chunk boundaries', () => {
  const bytes = new Uint8Array(2500).map((_, idx) => idx % 251);
  const chunks = splitCiphertextIntoChunks(bytes, 700);
  assert.equal(chunks.length, 4);
  const reassembled = reassembleChunksToCiphertext(chunks);
  assert.deepEqual(reassembled, bytes);
});

test('expanded vault capacity supports 100+ MB within Firestore per-chunk document bounds', () => {
  assert.equal(CHUNK_RAW_BYTES, 700_000);
  assert.equal(MAX_VAULT_CHUNKS, 150);
  assert.equal(MAX_VAULT_CIPHER_BYTES, 105_000_000);
  const maxChunkBytes = new Uint8Array(CHUNK_RAW_BYTES).fill(0x5a);
  const [b64] = splitCiphertextIntoChunks(maxChunkBytes);
  assert.ok(b64.length <= 960_000, `Expected base64 chunk <= 960000 chars, got ${b64.length}`);
});

