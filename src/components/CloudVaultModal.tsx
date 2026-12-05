import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Folder,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Radio,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { auth, signInWithGoogleForVault, signOutFirebaseUser } from '../firebase';
import type { SlideItem, WorkspaceFile } from '../types/workspace';
import { formatBytes } from '../utils/archiveSecurity';
import {
  type CloudStorageMode,
  type CloudVaultProgress,
  COMPACT_HEAVY_FILE_BYTES,
  FIRESTORE_UPGRADE_URL,
  getRootFolderForFile,
  SPARK_DAILY_WRITE_LIMIT_BYTES,
} from '../utils/cloudVault';
import {
  generateStrongVaultKey,
  MAX_VAULT_CIPHER_BYTES,
  SPARK_FREE_TIER_BYTES,
  validateVaultCredentials,
} from '../utils/cryptoVault';

export type CloudVaultTab = 'save' | 'unlock';

interface CloudVaultModalProps {
  open: boolean;
  initialTab: CloudVaultTab;
  linkedUsername: string | null;
  files: WorkspaceFile[];
  slides: SlideItem[];
  busy: boolean;
  progress: CloudVaultProgress | null;
  lastSavedAt: number | null;
  onClose: () => void;
  onCancelOperation: () => void;
  onSaveVault: (params: {
    username: string;
    secretKey: string;
    storageMode: CloudStorageMode;
    skipHeavyMedia: boolean;
    selectedRootFolders?: string[];
  }) => Promise<void>;
  onUnlockVault: (params: {
    username: string;
    secretKey: string;
    mergeIntoExisting: boolean;
  }) => Promise<void>;
  onClearVault: (params: { username: string; secretKey: string }) => Promise<void>;
  onOpenBeam?: () => void;
}

const OPTIMIZABLE_MIN_BYTES = 220 * 1024;

export function CloudVaultModal({
  open,
  initialTab,
  linkedUsername,
  files,
  slides,
  busy,
  progress,
  lastSavedAt,
  onClose,
  onCancelOperation,
  onSaveVault,
  onUnlockVault,
  onClearVault,
  onOpenBeam,
}: CloudVaultModalProps) {
  const [tab, setTab] = useState<CloudVaultTab>(initialTab);
  const [username, setUsername] = useState(linkedUsername ?? '');
  const [secretKey, setSecretKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [storageMode, setStorageMode] = useState<CloudStorageMode>('original');
  const [skipHeavyMedia, setSkipHeavyMedia] = useState(false);
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [mergeIntoExisting, setMergeIntoExisting] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedBundle, setCopiedBundle] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const [lastActionWasSave, setLastActionWasSave] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [authUser, setAuthUser] = useState<User | null>(() => auth.currentUser);
  const [authBusy, setAuthBusy] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
    });
    return () => unsub();
  }, []);

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setLocalError(null);
    try {
      await signInWithGoogleForVault();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setLocalError(`Google sign-in failed: ${msg}`);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignOut = async () => {
    setAuthBusy(true);
    setLocalError(null);
    try {
      await signOutFirebaseUser();
    } finally {
      setAuthBusy(false);
    }
  };

  // Root folder groups (e.g. merged ZIP folders) for optional selective sync
  const rootFolderGroups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number; bytes: number }>();
    for (const f of files) {
      const key = getRootFolderForFile(f);
      const existing = map.get(key);
      const dataLen = f.data.byteLength > 0 ? f.data.byteLength : f.size;
      const origLen = f.originalData?.byteLength ?? (f.hasOriginal ? f.originalSize ?? 0 : 0);
      let size = dataLen + origLen;
      if (storageMode === 'compact') {
        size = dataLen;
      } else if (storageMode === 'optimized') {
        if (
          f.category === 'image' &&
          f.mimeType !== 'image/gif' &&
          f.mimeType !== 'image/svg+xml' &&
          dataLen >= OPTIMIZABLE_MIN_BYTES
        ) {
          const ratio = f.mimeType === 'image/png' ? 0.18 : 0.35;
          size = Math.min(dataLen, Math.max(90 * 1024, Math.round(dataLen * ratio)));
        } else {
          size = dataLen;
        }
      }
      if (existing) {
        existing.count += 1;
        existing.bytes += size;
      } else {
        map.set(key, {
          key,
          label: key || 'Root files',
          count: 1,
          bytes: size,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.bytes - a.bytes);
  }, [files, storageMode]);

  const allFolderKeys = useMemo(
    () => rootFolderGroups.map((g) => g.key),
    [rootFolderGroups]
  );

  const hasMultipleFolders = rootFolderGroups.length > 1;
  const effectiveSelectedFolders = useMemo(() => {
    if (!hasMultipleFolders || selectedFolders.length === 0) return allFolderKeys;
    const valid = selectedFolders.filter((k) => allFolderKeys.includes(k));
    return valid.length > 0 ? valid : allFolderKeys;
  }, [hasMultipleFolders, selectedFolders, allFolderKeys]);

  const scopedFiles = useMemo(() => {
    if (!hasMultipleFolders) return files;
    const allowed = new Set(effectiveSelectedFolders);
    return files.filter((f) => allowed.has(getRootFolderForFile(f)));
  }, [files, hasMultipleFolders, effectiveSelectedFolders]);

  const heavyMediaStats = useMemo(() => {
    let count = 0;
    let bytes = 0;
    for (const f of scopedFiles) {
      if (f.category !== 'image' && f.size > COMPACT_HEAVY_FILE_BYTES) {
        count += 1;
        bytes += f.data.byteLength > 0 ? f.data.byteLength : f.size;
      }
    }
    return { count, bytes };
  }, [scopedFiles]);

  const activeFiles = useMemo(
    () =>
      scopedFiles.filter(
        (f) => !(skipHeavyMedia && f.category !== 'image' && f.size > COMPACT_HEAVY_FILE_BYTES)
      ),
    [scopedFiles, skipHeavyMedia]
  );

  const activeSlideCount = useMemo(() => {
    const ids = new Set(activeFiles.map((f) => f.id));
    return slides.filter((s) => ids.has(s.fileId)).length;
  }, [activeFiles, slides]);

  const sizeBreakdown = useMemo(() => {
    let originalTotal = 0;
    let backupBytes = 0;
    let compactTotal = 0;
    let optimizedEstTotal = 0;
    let nonImageBytes = 0;
    let optimizablePhotoCount = 0;

    for (const f of activeFiles) {
      const dataLen = f.data.byteLength > 0 ? f.data.byteLength : f.size;
      const origLen = f.originalData?.byteLength ?? (f.hasOriginal ? f.originalSize ?? 0 : 0);
      originalTotal += dataLen + origLen;
      backupBytes += origLen;
      compactTotal += dataLen;

      if (
        f.category === 'image' &&
        f.mimeType !== 'image/gif' &&
        f.mimeType !== 'image/svg+xml' &&
        dataLen >= OPTIMIZABLE_MIN_BYTES
      ) {
        optimizablePhotoCount += 1;
        // Conservative estimate for 1920px WebP/JPEG @ 0.80 quality
        const ratio = f.mimeType === 'image/png' ? 0.18 : 0.35;
        optimizedEstTotal += Math.min(dataLen, Math.max(90 * 1024, Math.round(dataLen * ratio)));
      } else {
        optimizedEstTotal += dataLen;
        if (f.category !== 'image') nonImageBytes += dataLen;
      }
    }

    return {
      originalTotal,
      backupBytes,
      compactTotal,
      optimizedEstTotal,
      nonImageBytes,
      optimizablePhotoCount,
    };
  }, [activeFiles]);

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;

    setTab(initialTab);
    setLocalError(null);
    setLocalSuccess(null);
    setLastActionWasSave(false);
    setConfirmClearOpen(false);
    setFolderPickerOpen(false);
    setSelectedFolders(allFolderKeys);
    setSkipHeavyMedia(false);

    if (linkedUsername && !username) {
      setUsername(linkedUsername);
    }

    // Smart initial mode suggestion so large enhanced workspaces don't upload 3x duplicate backups by default
    const fullRaw = files.reduce(
      (sum, f) =>
        sum +
        (f.data.byteLength > 0 ? f.data.byteLength : f.size) +
        (f.originalData?.byteLength ?? (f.hasOriginal ? f.originalSize ?? 0 : 0)),
      0
    );
    const fullNoBackups = files.reduce(
      (sum, f) => sum + (f.data.byteLength > 0 ? f.data.byteLength : f.size),
      0
    );
    const backupOverhead = fullRaw - fullNoBackups;
    if (fullRaw > MAX_VAULT_CIPHER_BYTES) {
      setStorageMode(fullNoBackups <= MAX_VAULT_CIPHER_BYTES ? 'compact' : 'optimized');
    } else if (backupOverhead > 20 * 1024 * 1024) {
      setStorageMode('compact');
    } else {
      setStorageMode('original');
    }
  }, [open, initialTab, linkedUsername, username, files, allFolderKeys]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const hasWorkspaceContent = activeFiles.length > 0 || activeSlideCount > 0;
  const displayedEstimate =
    storageMode === 'original'
      ? sizeBreakdown.originalTotal
      : storageMode === 'compact'
        ? sizeBreakdown.compactTotal
        : sizeBreakdown.optimizedEstTotal;

  // In Web Photos mode, don't block submission on rough estimates unless non-image files alone exceed limit
  const overHardLimit =
    storageMode === 'optimized'
      ? sizeBreakdown.nonImageBytes > MAX_VAULT_CIPHER_BYTES
      : displayedEstimate > MAX_VAULT_CIPHER_BYTES;

  const nearSparkFreeTier = !overHardLimit && displayedEstimate > SPARK_FREE_TIER_BYTES * 0.82;
  const fillPercent = Math.min(100, (displayedEstimate / MAX_VAULT_CIPHER_BYTES) * 100);

  const toggleFolderKey = (key: string) => {
    setSelectedFolders((prev) => {
      const current = prev.length > 0 ? prev : allFolderKeys;
      if (current.includes(key)) {
        if (current.length <= 1) return current; // Keep at least one folder selected
        return current.filter((k) => k !== key);
      }
      return [...current, key];
    });
  };

  const handleGenerateKey = () => {
    const generated = generateStrongVaultKey();
    setSecretKey(generated);
    setShowKey(true);
    setLocalError(null);
  };

  const handleCopyKey = async () => {
    if (!secretKey) return;
    try {
      await navigator.clipboard.writeText(secretKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleCopyShareCard = async () => {
    if (!username || !secretKey) return;
    try {
      await navigator.clipboard.writeText(
        `SAJVIXO Cloud Vault\nUsername: ${username.trim().toLowerCase()}\nEncryption Key: ${secretKey}`
      );
      setCopiedBundle(true);
      setTimeout(() => setCopiedBundle(false), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleSaveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setLocalSuccess(null);
    setLastActionWasSave(false);

    const check = validateVaultCredentials(username, secretKey);
    if (!check.valid) {
      setLocalError(check.reason || 'Enter a valid username and encryption key.');
      return;
    }

    if (!hasWorkspaceContent) {
      setLocalError('Add or extract at least one file before saving to Cloud Vault.');
      return;
    }

    const isSubsetFolders =
      hasMultipleFolders && effectiveSelectedFolders.length < allFolderKeys.length;

    try {
      await onSaveVault({
        username: check.normalizedUsername,
        secretKey,
        storageMode,
        skipHeavyMedia,
        selectedRootFolders: isSubsetFolders ? effectiveSelectedFolders : undefined,
      });
      setUsername(check.normalizedUsername);
      setLastActionWasSave(true);
      setLocalSuccess(
        `Encrypted and saved persistently under "${check.normalizedUsername}". Unlock it on any device with your key — no expiry.`
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Unable to save encrypted Cloud Vault.'
      );
    }
  };

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setLocalSuccess(null);
    setLastActionWasSave(false);

    const check = validateVaultCredentials(username, secretKey);
    if (!check.valid) {
      setLocalError(check.reason || 'Enter a valid username and encryption key.');
      return;
    }

    try {
      await onUnlockVault({
        username: check.normalizedUsername,
        secretKey,
        mergeIntoExisting,
      });
      setUsername(check.normalizedUsername);
      setLocalSuccess(
        `Unlocked "${check.normalizedUsername}" and decrypted your workspace locally.`
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Unable to unlock Cloud Vault.'
      );
    }
  };

  const handleClearConfirm = async () => {
    setLocalError(null);
    setLocalSuccess(null);
    setLastActionWasSave(false);
    const check = validateVaultCredentials(username, secretKey);
    if (!check.valid) {
      setLocalError(check.reason || 'Enter username and key to erase vault.');
      setConfirmClearOpen(false);
      return;
    }
    try {
      await onClearVault({ username: check.normalizedUsername, secretKey });
      setConfirmClearOpen(false);
      setLocalSuccess(`Cloud Vault "${check.normalizedUsername}" has been cleared.`);
    } catch (err) {
      setConfirmClearOpen(false);
      setLocalError(err instanceof Error ? err.message : 'Unable to clear Cloud Vault.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#181715]/60 dark:bg-black/75 p-3 sm:p-4 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloud-vault-title"
    >
      <div className="w-full max-w-lg max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-2xl border border-[#E5DFD3] dark:border-[#2E2B26] bg-[#FAF8F4] dark:bg-[#1A1815] p-4 sm:p-6 shadow-2xl my-auto">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 sm:gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#D8D0C2] dark:border-[#3A352E] bg-[#F3EFE6] dark:bg-[#26221B] text-[#8C6B32] dark:text-[#C29B57]">
              <Cloud className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="cloud-vault-title"
                className="font-serif text-xl sm:text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Zero-Knowledge Cloud Vault
              </h2>
              <p className="text-xs text-[#6B655D] dark:text-[#A39B8E]">
                Cross-device streaming storage · Up to {formatBytes(MAX_VAULT_CIPHER_BYTES)} · Never expires
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close Cloud Vault dialog"
            className="rounded-lg p-1.5 text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#EFE9DD] dark:hover:bg-[#27241F] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Account Ownership Gate (Firebase Auth) */}
        <div
          data-testid="cloud-vault-auth-bar"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/80 dark:bg-[#1E1C19] px-3 py-2 text-xs"
        >
          {authUser ? (
            <>
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#8C6B32] dark:text-[#C29B57]" />
                <span className="truncate text-[#181715] dark:text-[#F4F0E8]">
                  Signed in as <strong>{authUser.email || 'Google Account'}</strong>
                </span>
              </div>
              <button
                type="button"
                disabled={busy || authBusy}
                onClick={() => void handleGoogleSignOut()}
                className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] px-2 py-1 text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8] disabled:opacity-45"
              >
                <LogOut className="h-3 w-3" />
                Sign out
              </button>
            </>
          ) : (
            <>
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#8C6B32] dark:text-[#C29B57]" />
                <span className="text-[11px] leading-snug text-[#4F4A43] dark:text-[#D5CEC2]">
                  Sign in with Google to lock your Cloud Vault privately to your account (offline files &amp; P2P Beam need no login).
                </span>
              </div>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void handleGoogleSignIn()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-2.5 py-1.5 text-[11px] font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90 disabled:opacity-45 shrink-0"
              >
                {authBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <LogIn className="h-3 w-3" />}
                Sign in with Google
              </button>
            </>
          )}
        </div>

        {/* Tab Selector */}
        <div
          role="tablist"
          aria-label="Cloud Vault actions"
          className="mt-5 grid grid-cols-2 gap-1.5 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6] dark:bg-[#141311] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'save'}
            disabled={busy}
            onClick={() => {
              setTab('save');
              setLocalError(null);
              setLocalSuccess(null);
              setLastActionWasSave(false);
            }}
            className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              tab === 'save'
                ? 'bg-white dark:bg-[#26221B] text-[#181715] dark:text-[#F4F0E8] shadow-xs'
                : 'text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
            }`}
          >
            <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
            Save Workspace
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'unlock'}
            disabled={busy}
            onClick={() => {
              setTab('unlock');
              setLocalError(null);
              setLocalSuccess(null);
              setLastActionWasSave(false);
            }}
            className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              tab === 'unlock'
                ? 'bg-white dark:bg-[#26221B] text-[#181715] dark:text-[#F4F0E8] shadow-xs'
                : 'text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
            }`}
          >
            <CloudDownload className="h-3.5 w-3.5" aria-hidden="true" />
            Unlock From Cloud
          </button>
        </div>

        {/* Status / Error Feedback */}
        {localError && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-300 break-words space-y-2"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{localError}</span>
            </div>
            {/quota|did not respond|write limit|timed out/i.test(localError) && (
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {onOpenBeam && (
                  <button
                    type="button"
                    onClick={onOpenBeam}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-2.5 py-1 text-[11px] font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90"
                  >
                    <Radio className="h-3 w-3" />
                    Transfer Free via P2P Beam (QR)
                  </button>
                )}
                <a
                  href={FIRESTORE_UPGRADE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-red-300 dark:border-red-800 bg-white/80 dark:bg-[#1B1916] px-2.5 py-1 text-[11px] font-medium text-red-800 dark:text-red-200 hover:bg-white"
                >
                  Upgrade Firebase Quota
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </div>
        )}

        {localSuccess && (
          <div
            role="status"
            className="mt-4 rounded-xl border border-[#9E7B3E]/40 dark:border-[#C29B57]/40 bg-[#F3EFE6] dark:bg-[#25211A] px-3.5 py-3 text-xs text-[#181715] dark:text-[#F4F0E8] space-y-2"
          >
            <div className="flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-[#8C6B32] dark:text-[#C29B57]" />
              <span>{localSuccess}</span>
            </div>
            {lastActionWasSave && tab === 'save' && username && secretKey && (
              <button
                type="button"
                onClick={handleCopyShareCard}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8D0C2] dark:border-[#3A352E] bg-white dark:bg-[#1B1916] px-2.5 py-1.5 text-[11px] font-medium text-[#8C6B32] dark:text-[#C29B57] hover:bg-[#FAF8F4]"
              >
                {copiedBundle ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedBundle ? 'Copied Username & Key' : 'Copy Username & Key for Other Devices'}
              </button>
            )}
          </div>
        )}

        {/* Active Progress */}
        {busy && progress && (
          <div className="mt-4 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] p-3.5">
            <div className="flex items-start justify-between gap-2 text-xs">
              <span className="flex items-start gap-2 font-medium text-[#181715] dark:text-[#F4F0E8] min-w-0 leading-snug">
                <Loader2 className="h-3.5 w-3.5 shrink-0 mt-0.5 animate-spin text-[#8C6B32] dark:text-[#C29B57]" />
                <span className="break-words">{progress.detail}</span>
              </span>
              <span className="font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57] shrink-0">
                {progress.percent}%
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
              <div
                className="h-full rounded-full bg-[#9E7B3E] dark:bg-[#C29B57] transition-all duration-150"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
            {progress.phase !== 'finalizing' && (
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  onClick={onCancelOperation}
                  className="text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:text-red-700 dark:hover:text-red-400"
                >
                  Cancel transfer
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'save' ? (
          <form onSubmit={handleSaveSubmit} className="mt-5 space-y-4">
            {/* Workspace Payload Snapshot & Capacity Meter */}
            <div className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] px-3.5 py-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#6B655D] dark:text-[#A39B8E]">
                  Payload:{' '}
                  <strong className="font-mono text-[#181715] dark:text-[#F4F0E8]">
                    {activeFiles.length} files · {activeSlideCount} slides
                  </strong>
                </span>
                <span
                  className={`font-mono tabular-nums ${
                    overHardLimit
                      ? 'text-red-700 dark:text-red-400 font-medium'
                      : nearSparkFreeTier
                        ? 'text-amber-700 dark:text-amber-400 font-medium'
                        : 'text-[#8C6B32] dark:text-[#C29B57]'
                  }`}
                >
                  ~{formatBytes(displayedEstimate)} / {formatBytes(MAX_VAULT_CIPHER_BYTES)}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
                <div
                  className={`h-full rounded-full transition-all duration-200 ${
                    overHardLimit
                      ? 'bg-red-600 dark:bg-red-500'
                      : nearSparkFreeTier
                        ? 'bg-amber-600 dark:bg-amber-400'
                        : 'bg-[#9E7B3E] dark:bg-[#C29B57]'
                  }`}
                  style={{ width: `${Math.max(hasWorkspaceContent ? 2 : 0, fillPercent)}%` }}
                />
              </div>
              {!overHardLimit && !nearSparkFreeTier && displayedEstimate > SPARK_DAILY_WRITE_LIMIT_BYTES && (
                <p className="text-[11px] leading-snug text-amber-800 dark:text-amber-300">
                  Exceeds Firebase’s ~39 MB/day free-tier write budget (40k × 1 KiB units). Pick <strong>Web Photos</strong>, select fewer folders, or use{' '}
                  {onOpenBeam ? (
                    <button
                      type="button"
                      onClick={onOpenBeam}
                      className="underline font-medium hover:opacity-80"
                    >
                      P2P Beam (QR)
                    </button>
                  ) : (
                    <strong>P2P Beam (QR)</strong>
                  )}{' '}
                  for unlimited direct phone ↔ laptop transfers.
                </p>
              )}
              {nearSparkFreeTier && (
                <p className="text-[11px] leading-snug text-amber-800 dark:text-amber-300">
                  Large vault ({formatBytes(displayedEstimate)}). Firebase’s free tier includes 1 GB total storage and ~39 MB/day of writes — use <strong>Web Photos</strong> mode, select fewer folders, or transfer directly with <strong>P2P Beam (QR)</strong>.
                </p>
              )}
              {overHardLimit && (
                <p className="text-[11px] leading-snug text-red-700 dark:text-red-400">
                  Exceeds the {formatBytes(MAX_VAULT_CIPHER_BYTES)} single-vault ceiling. Switch to <strong>Compact</strong> or <strong>Web Photos</strong>, or split folders across separate vault usernames.
                </p>
              )}
            </div>

            {/* Storage Mode Selector */}
            <div>
              <p className="text-xs font-medium text-[#181715] dark:text-[#F4F0E8] mb-1.5">
                Cloud Storage Mode
              </p>
              <div
                role="radiogroup"
                aria-label="Cloud Storage Mode"
                className="grid grid-cols-3 gap-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={storageMode === 'original'}
                  disabled={busy}
                  onClick={() => setStorageMode('original')}
                  className={`rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    storageMode === 'original'
                      ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#26221B]'
                      : 'border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 hover:border-[#C8BFA9]'
                  }`}
                >
                  <p className="text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]">
                    Original
                  </p>
                  <p className="mt-0.5 text-[10px] font-mono text-[#8C6B32] dark:text-[#C29B57]">
                    {formatBytes(sizeBreakdown.originalTotal)}
                  </p>
                  <p className="mt-0.5 text-[10px] leading-tight text-[#6B655D] dark:text-[#A39B8E]">
                    Full files + backups
                  </p>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={storageMode === 'compact'}
                  disabled={busy}
                  onClick={() => setStorageMode('compact')}
                  className={`rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    storageMode === 'compact'
                      ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#26221B]'
                      : 'border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 hover:border-[#C8BFA9]'
                  }`}
                >
                  <p className="text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]">
                    Compact
                  </p>
                  <p className="mt-0.5 text-[10px] font-mono text-[#8C6B32] dark:text-[#C29B57]">
                    {formatBytes(sizeBreakdown.compactTotal)}
                  </p>
                  <p className="mt-0.5 text-[10px] leading-tight text-[#6B655D] dark:text-[#A39B8E]">
                    {sizeBreakdown.backupBytes > 0
                      ? `Saves ${formatBytes(sizeBreakdown.backupBytes)}`
                      : 'Skips undo copies'}
                  </p>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={storageMode === 'optimized'}
                  disabled={busy}
                  onClick={() => setStorageMode('optimized')}
                  className={`rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    storageMode === 'optimized'
                      ? 'border-[#9E7B3E] dark:border-[#C29B57] bg-[#F3EFE6] dark:bg-[#26221B]'
                      : 'border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 hover:border-[#C8BFA9]'
                  }`}
                >
                  <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]">
                    <Sparkles className="h-2.5 w-2.5 text-[#8C6B32] dark:text-[#C29B57]" />
                    Web Photos
                  </p>
                  <p className="mt-0.5 text-[10px] font-mono text-[#8C6B32] dark:text-[#C29B57]">
                    ~{formatBytes(sizeBreakdown.optimizedEstTotal)}
                  </p>
                  <p className="mt-0.5 text-[10px] leading-tight text-[#6B655D] dark:text-[#A39B8E]">
                    1920px crisp sync
                  </p>
                </button>
              </div>
              {storageMode === 'optimized' && sizeBreakdown.optimizablePhotoCount > 0 && (
                <p className="mt-1.5 text-[11px] text-[#6B655D] dark:text-[#A39B8E]">
                  Compresses cloud copies of {sizeBreakdown.optimizablePhotoCount} photo(s) to 1920px WebP/JPEG without altering your local originals.
                </p>
              )}
            </div>

            {/* Optional Folder Picker when multiple ZIP archives/folders exist */}
            {hasMultipleFolders && (
              <div className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 overflow-hidden">
                <button
                  type="button"
                  disabled={busy}
                  aria-expanded={folderPickerOpen}
                  onClick={() => setFolderPickerOpen((o) => !o)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-xs text-[#181715] dark:text-[#F4F0E8] hover:bg-[#F3EFE6]/70 dark:hover:bg-[#26221B]/60"
                >
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Folder className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" />
                    Folders included ({effectiveSelectedFolders.length} of {allFolderKeys.length})
                  </span>
                  {folderPickerOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 text-[#6B655D]" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-[#6B655D]" />
                  )}
                </button>
                {folderPickerOpen && (
                  <div className="border-t border-[#E5DFD3] dark:border-[#2C2924] px-3 py-2 max-h-36 overflow-y-auto space-y-1.5">
                    {rootFolderGroups.map((group) => {
                      const checked = effectiveSelectedFolders.includes(group.key);
                      return (
                        <label
                          key={group.key || '__root__'}
                          className="flex items-center justify-between gap-2 text-xs cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={() => toggleFolderKey(group.key)}
                              className="rounded border-[#D8D0C2] accent-[#9E7B3E]"
                            />
                            <span className="truncate text-[#181715] dark:text-[#F4F0E8]">
                              {group.label}
                            </span>
                            <span className="text-[10px] text-[#6B655D] dark:text-[#A39B8E] shrink-0">
                              ({group.count})
                            </span>
                          </span>
                          <span className="font-mono text-[10px] text-[#6B655D] dark:text-[#A39B8E] shrink-0">
                            {formatBytes(group.bytes)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Optional Heavy Video/Audio Skip (shown only when >50 MB non-image files exist) */}
            {heavyMediaStats.count > 0 && (
              <label className="flex items-start gap-2.5 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 px-3 py-2 text-xs cursor-pointer">
                <input
                  id="vault-skip-heavy"
                  type="checkbox"
                  checked={skipHeavyMedia}
                  disabled={busy}
                  onChange={(e) => setSkipHeavyMedia(e.target.checked)}
                  className="mt-0.5 rounded border-[#D8D0C2] accent-[#9E7B3E]"
                />
                <span className="text-[#6B655D] dark:text-[#A39B8E] leading-relaxed">
                  Skip {heavyMediaStats.count} non-image media file(s) over{' '}
                  {Math.round(COMPACT_HEAVY_FILE_BYTES / (1024 * 1024))} MB (saves{' '}
                  <strong className="font-mono text-[#181715] dark:text-[#F4F0E8]">
                    {formatBytes(heavyMediaStats.bytes)}
                  </strong>
                  ).
                </span>
              </label>
            )}

            <div>
              <label
                htmlFor="vault-save-username"
                className="block text-xs font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Vault Username
              </label>
              <input
                id="vault-save-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={busy}
                placeholder="e.g. rohan-studio"
                autoComplete="off"
                className="mt-1.5 w-full rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] px-3.5 py-2.5 text-sm text-[#181715] dark:text-[#F4F0E8] focus:border-[#9E7B3E] dark:focus:border-[#C29B57] focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-[#6B655D] dark:text-[#A39B8E]">
                3–64 characters (letters, numbers, dots, underscores, or hyphens).
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="vault-save-key"
                  className="block text-xs font-medium text-[#181715] dark:text-[#F4F0E8]"
                >
                  Secret Encryption Key
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleGenerateKey}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline"
                  >
                    <KeyRound className="h-3 w-3" />
                    Generate Strong Key
                  </button>
                  {secretKey && (
                    <button
                      type="button"
                      onClick={handleCopyKey}
                      aria-label="Copy encryption key"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                    >
                      {copiedKey ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey ? 'Copied' : 'Copy'}
                    </button>
                  )}
                </div>
              </div>

              <div className="relative mt-1.5">
                <input
                  id="vault-save-key"
                  type={showKey ? 'text' : 'password'}
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value)}
                  disabled={busy}
                  placeholder="Min 12 characters or click Generate Strong Key"
                  autoComplete="new-password"
                  className="w-full rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] pl-3.5 pr-10 py-2.5 text-sm font-mono text-[#181715] dark:text-[#F4F0E8] focus:border-[#9E7B3E] dark:focus:border-[#C29B57] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  aria-label={showKey ? 'Hide encryption key' : 'Show encryption key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-start gap-2 text-[11px] leading-relaxed text-[#6B655D] dark:text-[#A39B8E]">
              <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#8C6B32] dark:text-[#C29B57]" />
              <span>
                Stream-encrypted slice by slice locally with AES-256-GCM before upload. Nobody can decrypt or overwrite this username without the matching key.
              </span>
            </div>

            <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
              {!confirmClearOpen ? (
                <button
                  type="button"
                  disabled={busy || !authUser}
                  onClick={() => setConfirmClearOpen(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:underline disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Cloud Vault
                </button>
              ) : (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={busy || !authUser}
                    onClick={handleClearConfirm}
                    className="rounded-lg bg-red-700 px-2.5 py-1.5 font-medium text-white hover:bg-red-800"
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearOpen(false)}
                    className="text-[#6B655D] dark:text-[#A39B8E] hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={busy || !authUser || !hasWorkspaceContent || overHardLimit}
                className="inline-flex items-center gap-2 rounded-xl bg-[#181715] dark:bg-[#C29B57] px-5 py-2.5 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90 transition-opacity disabled:opacity-45 whitespace-nowrap shrink-0 ml-auto"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="h-3.5 w-3.5" />
                )}
                Encrypt &amp; Save to Cloud
              </button>
            </div>

            {lastSavedAt && (
              <p className="text-right text-[11px] font-mono text-[#6B655D] dark:text-[#A39B8E]">
                Last cloud sync: {new Date(lastSavedAt).toLocaleString()}
              </p>
            )}
          </form>
        ) : (
          <form onSubmit={handleUnlockSubmit} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="vault-unlock-username"
                className="block text-xs font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Vault Username
              </label>
              <input
                id="vault-unlock-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={busy}
                placeholder="Enter your saved vault username"
                autoComplete="off"
                className="mt-1.5 w-full rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] px-3.5 py-2.5 text-sm text-[#181715] dark:text-[#F4F0E8] focus:border-[#9E7B3E] dark:focus:border-[#C29B57] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="vault-unlock-key"
                className="block text-xs font-medium text-[#181715] dark:text-[#F4F0E8]"
              >
                Secret Encryption Key
              </label>
              <div className="relative mt-1.5">
                <input
                  id="vault-unlock-key"
                  type={showKey ? 'text' : 'password'}
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value)}
                  disabled={busy}
                  placeholder="Enter your encryption key"
                  autoComplete="current-password"
                  className="w-full rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] pl-3.5 pr-10 py-2.5 text-sm font-mono text-[#181715] dark:text-[#F4F0E8] focus:border-[#9E7B3E] dark:focus:border-[#C29B57] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  aria-label={showKey ? 'Hide encryption key' : 'Show encryption key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 px-3 py-2.5 text-xs cursor-pointer">
              <input
                id="vault-merge-mode"
                type="checkbox"
                checked={mergeIntoExisting}
                disabled={busy}
                onChange={(e) => setMergeIntoExisting(e.target.checked)}
                className="mt-0.5 rounded border-[#D8D0C2] accent-[#9E7B3E]"
              />
              <span className="text-[#6B655D] dark:text-[#A39B8E] leading-relaxed">
                <strong className="text-[#181715] dark:text-[#F4F0E8]">Merge into local files</strong>{' '}
                — keep existing local workspace files and add cloud vault contents alongside them.
              </span>
            </label>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={busy || !authUser}
                className="inline-flex items-center gap-2 rounded-xl bg-[#181715] dark:bg-[#C29B57] px-5 py-2.5 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90 transition-opacity disabled:opacity-45 whitespace-nowrap shrink-0"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudDownload className="h-3.5 w-3.5" />
                )}
                Unlock &amp; Load Workspace
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
