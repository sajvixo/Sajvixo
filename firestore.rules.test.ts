import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const rulesSource = fs.readFileSync('firestore.rules', 'utf8');

test('rules enforce global default-deny and forbid list enumeration', () => {
  assert.match(rulesSource, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  const listDenies = rulesSource.match(/allow list: if false;/g) ?? [];
  assert.equal(listDenies.length, 2, 'Both vaults and chunks collections must deny list');
});

test('rules require Firebase Auth sign-in and enforce immutable ownerUid isolation', () => {
  assert.match(rulesSource, /function isSignedIn\(\)\s*\{\s*return request\.auth != null/);
  assert.match(rulesSource, /ownerUid == request\.auth\.uid/);
  assert.match(rulesSource, /incoming\(\)\.ownerUid == existing\(\)\.ownerUid/);
  assert.match(rulesSource, /'ownerUid'/);
  // Every allow get/create/update/delete rule that grants access must gate on isSignedIn()
  const vaultGet = rulesSource.match(/match \/vaults\/\{vaultId\}[\s\S]*?allow get: if ([^;]+);/);
  assert.ok(vaultGet && vaultGet[1].includes('isSignedIn()'), 'vault get must require auth');
  assert.ok(vaultGet && vaultGet[1].includes('isOwner(existing().ownerUid)'), 'vault get must check ownerUid');

  const vaultCreate = rulesSource.match(/allow create: if ([^;]+);/);
  assert.ok(vaultCreate && vaultCreate[1].includes('isSignedIn()'), 'vault create must require auth');

  const chunkBlock = rulesSource.split('match /chunks/{chunkId}')[1] ?? '';
  assert.match(chunkBlock, /allow get: if isSignedIn\(\)[\s\S]*?isOwner\(parentVaultData\(vaultId\)\.ownerUid\)/);
  assert.match(chunkBlock, /allow create: if isSignedIn\(\)[\s\S]*?isOwner\(parentVaultData\(vaultId\)\.ownerUid\)/);
});

test('rules forbid deleting vaults, forbid mutating chunks, and restrict chunk delete to owner non-active revisions', () => {
  const vaultHeaderSection = rulesSource.split('match /chunks/{chunkId}')[0] ?? '';
  assert.match(vaultHeaderSection, /allow delete: if false;/);

  const chunkBlock = rulesSource.split('match /chunks/{chunkId}')[1] ?? '';
  assert.match(chunkBlock, /allow update: if false;/);
  assert.match(
    chunkBlock,
    /allow delete: if isSignedIn\(\)[\s\S]*?isOwner\(parentVaultData\(vaultId\)\.ownerUid\)[\s\S]*?existing\(\)\.revision != parentVaultData\(vaultId\)\.activeRevision/
  );
});

test('rules require SHA-256 lowercased writeProof verification and nonce rotation on update', () => {
  assert.match(
    rulesSource,
    /hashing\.sha256\(inc\.lastWriteProof\.toUtf8\(\)\)\.toHexString\(\)\.lower\(\) == ext\.writeProofHash/
  );
  assert.match(rulesSource, /inc\.writeNonce != ext\.writeNonce/);
  assert.match(rulesSource, /inc\.writeProofHash != ext\.writeProofHash/);
});

test('rules enforce server timestamps, strict key allowlists, and master-gate chunk validation', () => {
  assert.match(rulesSource, /data\.createdAt == request\.time|incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesSource, /isValidVaultHeader\(incoming\(\), vaultId\)/);
  assert.match(rulesSource, /isValidVaultChunk\(incoming\(\), vaultId\)/);
  assert.match(rulesSource, /isChunkAuthorizedByVault/);
  assert.match(rulesSource, /affectedKeys\(\)\.hasOnly/);
});

test('rules allow expanded 1800-chunk (1.50 GB) native-Bytes capacity with strict per-doc bounds', () => {
  assert.match(rulesSource, /\[0-9\]\{1,4\}/);
  assert.match(rulesSource, /data\.chunkCount <= 1800/);
  assert.match(rulesSource, /data\.index < 1800/);
  assert.match(rulesSource, /data\.dataBytes is bytes && data\.dataBytes\.size\(\) >= 17 && data\.dataBytes\.size\(\) <= 960000/);
  assert.match(rulesSource, /data\.totalCipherBytes <= 1650000000/);
});
