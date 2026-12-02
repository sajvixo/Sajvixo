# SAJVIXO Cloud Vault Security Specification

## 1. Data Invariants

1. **Zero-Knowledge Confidentiality**: Plaintext filenames, folder trees, media bytes, slideshow metadata, raw usernames, and encryption keys never leave the client unencrypted. `vaultId` is `SHA-256("sajvixo:vault:id:v1:" + normalizedUsername)`.
2. **Non-Enumerability**: `list` operations on `/vaults` and `/vaults/{vaultId}/chunks` are unconditionally denied (`allow list: if false;`). Only exact `get` lookups by 256-bit `vaultId` and explicit `${revision}_${index}` chunk IDs are permitted.
3. **Key-Verified Updates & Rolling Nonce Proof**: Updating `/vaults/{vaultId}` requires `lastWriteProof` whose lowercase SHA-256 digest matches `existing().writeProofHash`, AND requires rotating both `writeNonce` and `writeProofHash` in the same operation so the consumed `lastWriteProof` is permanently invalidated.
4. **Immortal Vault Ownership & Timestamps**: `vaultId`, `version`, and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`; `allow delete: if false;` prevents deleting and hijacking an existing handle.
5. **Master Gate & Crash-Safe Chunk Scoping**: Chunks in `/vaults/{vaultId}/chunks/{chunkId}` can only be created when the parent vault holds a matching non-empty `pendingBatchTokenHash`, `revision == parent.pendingRevision`, `index < parent.pendingChunkCount`, and `chunkId == parent.pendingRevision + "_" + string(index)`. Chunks are immutable (`allow update, delete: if false;`).
6. **Strict Bounds & Anti-Shadow Fields**: Every write enforces `keys().hasAll(...)` and `keys().hasOnly(...)`, strict regex patterns on IDs/hashes, and hard `.size()` limits on every string and integer field.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Target | Attack Vector | Expected Rule Outcome |
|---|--------|---------------|-----------------------|
| 1 | `/vaults` | Collection `list` scraping query | `PERMISSION_DENIED` (`allow list: if false`) |
| 2 | `/vaults/{vaultId}/chunks` | Subcollection `list` enumeration | `PERMISSION_DENIED` (`allow list: if false`) |
| 3 | `/vaults/{vaultId}` | Non-hex / poisoned `vaultId` (`"../admin"`, 1KB junk) | `PERMISSION_DENIED` (`isValidHexId` fails) |
| 4 | `/vaults/{vaultId}` | Shadow/ghost field injection (`{ ..., isAdmin: true }`) | `PERMISSION_DENIED` (`keys().hasOnly()` fails) |
| 5 | `/vaults/{vaultId}` | Update without valid `lastWriteProof` (wrong secret key) | `PERMISSION_DENIED` (`hasValidWriteProof` fails) |
| 6 | `/vaults/{vaultId}` | Update reusing same `writeNonce` / `writeProofHash` (replay attack) | `PERMISSION_DENIED` (`inc.writeNonce != ext.writeNonce` fails) |
| 7 | `/vaults/{vaultId}` | Spoofing `createdAt` or `updatedAt` with client timestamp | `PERMISSION_DENIED` (`== request.time` fails) |
| 8 | `/vaults/{vaultId}` | Changing immutable `createdAt` or `vaultId` on update | `PERMISSION_DENIED` (`== existing()` fails) |
| 9 | `/vaults/{vaultId}` | Direct `deleteDoc` to hijack a claimed username | `PERMISSION_DENIED` (`allow delete: if false`) |
| 10 | `/vaults/{vaultId}/chunks/{chunkId}` | Writing chunk with invalid `batchToken` or after finalize wiped `pendingBatchTokenHash` | `PERMISSION_DENIED` (`isChunkAuthorizedByVault` fails) |
| 11 | `/vaults/{vaultId}/chunks/{chunkId}` | Writing chunk with out-of-range `index >= pendingChunkCount` or mismatched `chunkId` | `PERMISSION_DENIED` (`index < pendingChunkCount && chunkId == ...` fails) |
| 12 | `/vaults/{vaultId}/chunks/{chunkId}` | Modifying or deleting an existing chunk (`update` / `delete`) | `PERMISSION_DENIED` (`allow update, delete: if false`) |
