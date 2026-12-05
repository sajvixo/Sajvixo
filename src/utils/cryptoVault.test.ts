import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHUNK_RAW_BYTES,
  createVaultV2StreamPlan,
  decryptVaultMeta,
  decryptVaultPayload,
  decryptVaultV2Chunk,
  deriveChunkIv,
  deriveVaultAesKey,
  deriveVaultId,
  deriveWriteProof,
  encryptVaultPayload,
  encryptVaultV2Chunk,
  generateStrongVaultKey,
  MAX_VAULT_CHUNKS,
  MAX_VAULT_CIPHER_BYTES,
  normalizeVaultUsername,
  randomBytes,
  reassembleChunksToCiphertext,
  sha256Hex,
  splitCiphertextIntoChunks,
  validateVaultCredentials,
  VaultV2StreamAssembler,
  type VaultSummaryMeta,
  type VaultWorkspaceSnapshot,
} from './cryptoVault';

test('validateVaultCredentials enforces safe usernames and 12-char minimum key length', () => {
  assert.equal(normalizeVaultUsername('  Rohan.Studio  '), 'rohan.studio');
  assert.equal(validateVaultCredentials('ab', '123456789012').valid, false);
  assert.equal(validateVaultCredentials('-bad-', '123456789012').valid, false);
  assert.equal(validateVaultCredentials('rohan-studio', 'short').valid, false);
  assert.equal(validateVaultCredentials('rohan-studio', '11charsonly').valid, false);
  assert.equal(validateVaultCredentials('rohan-studio', '12charsvalid').valid, true);
  assert.equal(validateVaultCredentials('rohan-studio', 'SVX-9F3K-82MP-7QWZ').valid, true);
});

test('deriveVaultId isolates owners and deriveWriteProof uses PBKDF2 rather than single SHA-256', async () => {
  const idA = await deriveVaultId('Rohan-Atelier');
  const idB = await deriveVaultId('rohan-atelier');
  const idOther = await deriveVaultId('rohan-atelier-2');
  assert.equal(idA.length, 64);
  assert.equal(idA, idB);
  assert.notEqual(idA, idOther);

  const idOwner1 = await deriveVaultId('rohan-atelier', 'uid_alice_123');
  const idOwner2 = await deriveVaultId('rohan-atelier', 'uid_bob_456');
  assert.equal(idOwner1.length, 64);
  assert.notEqual(idOwner1, idOwner2);
  assert.notEqual(idOwner1, idA);

  const nonceA = 'a'.repeat(32);
  const nonceB = 'b'.repeat(32);
  const proof1 = await deriveWriteProof(idOwner1, nonceA, 'secret-key-123');
  const proof1Repeat = await deriveWriteProof(idOwner1, nonceA, 'secret-key-123');
  const proof2 = await deriveWriteProof(idOwner1, nonceB, 'secret-key-123');
  assert.equal(proof1.length, 64);
  assert.equal(proof1, proof1Repeat);
  assert.notEqual(proof1, proof2);

  // Must not equal fast legacy single-round SHA-256
  const legacyFastHash = await sha256Hex(`sajvixo:write:v1:${idOwner1}:${nonceA}:secret-key-123`);
  assert.notEqual(proof1, legacyFastHash);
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

test('expanded vault capacity supports 1.50 GB within Firestore native-Bytes per-chunk bounds', () => {
  assert.equal(CHUNK_RAW_BYTES, 900_000);
  assert.equal(MAX_VAULT_CHUNKS, 1_800);
  assert.equal(MAX_VAULT_CIPHER_BYTES, 1_610_612_736);
  // 1 flag byte + CHUNK_RAW_BYTES + 16-byte AES-GCM tag must stay safely below 960,000 byte rule cap
  assert.ok(CHUNK_RAW_BYTES + 1 + 16 <= 960_000);
  assert.ok(MAX_VAULT_CHUNKS * CHUNK_RAW_BYTES >= MAX_VAULT_CIPHER_BYTES);
});

test('SVX2 streaming encryption/decryption round-trips across multi-chunk boundaries and rejects tampering/reordering', async () => {
  const compressibleText = new TextEncoder().encode('SAJVIXO editorial atelier notes. '.repeat(220));
  const randomLikeImage = new Uint8Array(4096).map((_, i) => (i * 73 + (i >> 3) * 19) % 256);
  const originalImage = new Uint8Array(2048).map((_, i) => (i * 41 + 13) % 256);
  const audioBytes = new Uint8Array(1536).map((_, i) => (i * 29) % 256);

  const snapshot: VaultWorkspaceSnapshot = {
    version: 1,
    explicitFolders: ['shoot-a', 'shoot-a/notes'],
    files: [
      {
        meta: {
          id: 'txt-1',
          name: 'notes.txt',
          path: 'shoot-a/notes/notes.txt',
          folderPath: 'shoot-a/notes',
          extension: 'txt',
          size: compressibleText.byteLength,
          category: 'text',
          mimeType: 'text/plain',
          lastModified: 1700000000000,
          dataByteLength: compressibleText.byteLength,
          originalByteLength: 0,
        },
        data: compressibleText,
      },
      {
        meta: {
          id: 'img-1',
          name: 'frame.jpg',
          path: 'shoot-a/frame.jpg',
          folderPath: 'shoot-a',
          extension: 'jpg',
          size: randomLikeImage.byteLength,
          category: 'image',
          mimeType: 'image/jpeg',
          lastModified: 1700000001000,
          enhancedPreset: 'warm',
          originalSize: originalImage.byteLength,
          dataByteLength: randomLikeImage.byteLength,
          originalByteLength: originalImage.byteLength,
        },
        data: randomLikeImage,
        originalData: originalImage,
      },
    ],
    studio: {
      title: 'Monsoon Reel',
      templateId: 'photo-story',
      aspectRatio: '9:16',
      musicVolume: 0.65,
      slides: [
        {
          id: 's1',
          fileId: 'img-1',
          name: 'frame.jpg',
          duration: 3.5,
          transition: 'fade',
        },
      ],
      audio: {
        name: 'score.wav',
        mimeType: 'audio/wav',
        size: audioBytes.byteLength,
        data: audioBytes,
      },
    },
  };

  // Force many chunk boundaries (1024-byte chunks) spanning header, text, image, originalData, and audio
  const plan = createVaultV2StreamPlan(snapshot, 1024);
  assert.ok(plan.chunkCount >= 10, `Expected >=10 chunks, got ${plan.chunkCount}`);

  const salt = randomBytes(16);
  const baseIv = randomBytes(12);
  const aesKey = await deriveVaultAesKey('SVX-TEST-KEY1-KEY2-KEY3', salt);
  const wrongKey = await deriveVaultAesKey('SVX-WRONG-KEY-9999-0000', salt);
  const vaultId = await deriveVaultId('monsoon-vault');
  const revision = 'rev2_0123456789abcdef0123';

  // Unique IV per chunk index
  assert.notDeepEqual(deriveChunkIv(baseIv, 0), deriveChunkIv(baseIv, 1));

  const encryptedChunks: Uint8Array[] = [];
  for (let i = 0; i < plan.chunkCount; i++) {
    encryptedChunks.push(
      await encryptVaultV2Chunk({
        aesKey,
        baseIv,
        rawSlice: plan.readChunk(i),
        vaultId,
        revision,
        index: i,
        totalChunks: plan.chunkCount,
      })
    );
  }

  // Compressible text chunks should shrink meaningfully
  const totalCipher = encryptedChunks.reduce((sum, c) => sum + c.byteLength, 0);
  assert.ok(totalCipher < plan.totalPlainBytes, 'Expected per-chunk zlib to compress repeated text');

  // Reassemble via streaming decoder
  const assembler = new VaultV2StreamAssembler();
  for (let i = 0; i < encryptedChunks.length; i++) {
    const plain = await decryptVaultV2Chunk({
      aesKey,
      baseIv,
      cipherBytes: encryptedChunks[i],
      vaultId,
      revision,
      index: i,
      totalChunks: plan.chunkCount,
    });
    assembler.push(plain);
  }
  const restored = assembler.finish();
  assert.equal(restored.files.length, 2);
  assert.deepEqual(restored.files[0].data, compressibleText);
  assert.deepEqual(restored.files[1].data, randomLikeImage);
  assert.deepEqual(restored.files[1].originalData, originalImage);
  assert.equal(restored.files[1].meta.enhancedPreset, 'warm');
  assert.deepEqual(restored.studio.audio?.data, audioBytes);
  assert.equal(restored.studio.title, 'Monsoon Reel');

  // Wrong key must reject
  await assert.rejects(() =>
    decryptVaultV2Chunk({
      aesKey: wrongKey,
      baseIv,
      cipherBytes: encryptedChunks[0],
      vaultId,
      revision,
      index: 0,
      totalChunks: plan.chunkCount,
    })
  );

  // Reordering/splicing chunk 1 into slot 0 must reject via AAD + IV binding
  await assert.rejects(() =>
    decryptVaultV2Chunk({
      aesKey,
      baseIv,
      cipherBytes: encryptedChunks[1],
      vaultId,
      revision,
      index: 0,
      totalChunks: plan.chunkCount,
    })
  );

  // Cross-revision replay must reject via AAD
  await assert.rejects(() =>
    decryptVaultV2Chunk({
      aesKey,
      baseIv,
      cipherBytes: encryptedChunks[0],
      vaultId,
      revision: 'rev2_differentrevision00',
      index: 0,
      totalChunks: plan.chunkCount,
    })
  );
});

test('SVX2 readFramedRawChunk + isChunkCompressible fast path skips zlib on JPG chunks and round-trips cleanly', async () => {
  const fakeJpg = new Uint8Array(6000).map((_, i) => (i * 131 + 7) % 256);
  const snapshot: VaultWorkspaceSnapshot = {
    version: 1,
    explicitFolders: ['photos'],
    files: [
      {
        meta: {
          id: 'jpg-1',
          name: 'portrait.jpg',
          path: 'photos/portrait.jpg',
          folderPath: 'photos',
          extension: 'jpg',
          size: fakeJpg.byteLength,
          category: 'image',
          mimeType: 'image/jpeg',
          lastModified: 1700000000000,
          dataByteLength: fakeJpg.byteLength,
          originalByteLength: 0,
        },
        data: fakeJpg,
      },
    ],
    studio: {
      title: 'Fast Path',
      templateId: 'cinematic-memories',
      aspectRatio: '16:9',
      musicVolume: 0.8,
      slides: [],
    },
  };

  const plan = createVaultV2StreamPlan(snapshot, 1024);
  // Chunk 0 contains the JSON header (compressible); middle pure-JPG chunks are not compressible
  assert.equal(plan.isChunkCompressible(0), true);
  assert.equal(plan.isChunkCompressible(plan.chunkCount - 1), false);

  const salt = randomBytes(16);
  const baseIv = randomBytes(12);
  const aesKey = await deriveVaultAesKey('SVX-FAST-PATH-1234-5678', salt);
  const vaultId = await deriveVaultId('fast-path-vault');
  const revision = 'rev2_fedcba9876543210abcd';

  const assembler = new VaultV2StreamAssembler();
  for (let i = 0; i < plan.chunkCount; i++) {
    const compressible = plan.isChunkCompressible(i);
    const cipher = await encryptVaultV2Chunk({
      aesKey,
      baseIv,
      preframedRawSlice: plan.readFramedRawChunk(i),
      skipCompression: !compressible,
      vaultId,
      revision,
      index: i,
      totalChunks: plan.chunkCount,
    });
    const plain = await decryptVaultV2Chunk({
      aesKey,
      baseIv,
      cipherBytes: cipher,
      vaultId,
      revision,
      index: i,
      totalChunks: plan.chunkCount,
    });
    assembler.push(plain);
  }
  const restored = assembler.finish();
  assert.deepEqual(restored.files[0].data, fakeJpg);
});



