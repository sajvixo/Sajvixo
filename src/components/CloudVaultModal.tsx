import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { SlideItem, WorkspaceFile } from '../types/workspace';
import { formatBytes } from '../utils/archiveSecurity';
import { COMPACT_HEAVY_FILE_BYTES, type CloudVaultProgress } from '../utils/cloudVault';
import {
  generateStrongVaultKey,
  MAX_VAULT_CIPHER_BYTES,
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
  onSaveVault: (params: {
    username: string;
    secretKey: string;
    compactMode: boolean;
  }) => Promise<void>;
  onUnlockVault: (params: {
    username: string;
    secretKey: string;
    mergeIntoExisting: boolean;
  }) => Promise<void>;
  onClearVault: (params: { username: string; secretKey: string }) => Promise<void>;
}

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
  onSaveVault,
  onUnlockVault,
  onClearVault,
}: CloudVaultModalProps) {
  const [tab, setTab] = useState<CloudVaultTab>(initialTab);
  const [username, setUsername] = useState(linkedUsername ?? '');
  const [secretKey, setSecretKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [compactMode, setCompactMode] = useState(false);
  const [mergeIntoExisting, setMergeIntoExisting] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedBundle, setCopiedBundle] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const rawTotalBytes = useMemo(
    () => files.reduce((sum, f) => sum + f.data.byteLength + (f.originalData?.byteLength ?? 0), 0),
    [files]
  );

  const compactEstimatedBytes = useMemo(
    () =>
      files
        .filter((f) => f.category === 'image' || f.size <= COMPACT_HEAVY_FILE_BYTES)
        .reduce((sum, f) => sum + f.data.byteLength, 0),
    [files]
  );

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;

    setTab(initialTab);
    setLocalError(null);
    setLocalSuccess(null);
    setConfirmClearOpen(false);
    if (linkedUsername && !username) {
      setUsername(linkedUsername);
    }
    if (rawTotalBytes > MAX_VAULT_CIPHER_BYTES * 0.75) {
      setCompactMode(true);
    }
  }, [open, initialTab, linkedUsername, rawTotalBytes, username]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const hasWorkspaceContent = files.length > 0 || slides.length > 0;
  const displayedEstimate = compactMode ? compactEstimatedBytes : rawTotalBytes;
  const overHardLimit = displayedEstimate > MAX_VAULT_CIPHER_BYTES;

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

    const check = validateVaultCredentials(username, secretKey);
    if (!check.valid) {
      setLocalError(check.reason || 'Enter a valid username and encryption key.');
      return;
    }

    if (!hasWorkspaceContent) {
      setLocalError('Add or extract at least one file before saving to Cloud Vault.');
      return;
    }

    try {
      await onSaveVault({
        username: check.normalizedUsername,
        secretKey,
        compactMode,
      });
      setUsername(check.normalizedUsername);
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
                Cross-device persistent storage · No login · Never expires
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
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-300"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{localError}</span>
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
            {tab === 'save' && username && secretKey && (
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
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-2 font-medium text-[#181715] dark:text-[#F4F0E8]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8C6B32] dark:text-[#C29B57]" />
                {progress.detail}
              </span>
              <span className="font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
                {progress.percent}%
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#EFE9DD] dark:bg-[#2A2620]">
              <div
                className="h-full rounded-full bg-[#9E7B3E] dark:bg-[#C29B57] transition-all duration-150"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}

        {tab === 'save' ? (
          <form onSubmit={handleSaveSubmit} className="mt-5 space-y-4">
            {/* Workspace Payload Snapshot Info */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1E1C19] px-3.5 py-2.5 text-xs">
              <span className="text-[#6B655D] dark:text-[#A39B8E]">
                Payload:{' '}
                <strong className="font-mono text-[#181715] dark:text-[#F4F0E8]">
                  {files.length} files · {slides.length} slides
                </strong>
              </span>
              <span
                className={`font-mono tabular-nums ${
                  overHardLimit
                    ? 'text-red-700 dark:text-red-400 font-medium'
                    : 'text-[#8C6B32] dark:text-[#C29B57]'
                }`}
              >
                ~{formatBytes(displayedEstimate)} / {formatBytes(MAX_VAULT_CIPHER_BYTES)}
              </span>
            </div>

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
                  placeholder="Min 8 characters or click Generate Strong Key"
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

            <label className="flex items-start gap-2.5 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white/70 dark:bg-[#1E1C19]/70 px-3 py-2.5 text-xs cursor-pointer">
              <input
                id="vault-compact-mode"
                type="checkbox"
                checked={compactMode}
                disabled={busy}
                onChange={(e) => setCompactMode(e.target.checked)}
                className="mt-0.5 rounded border-[#D8D0C2] accent-[#9E7B3E]"
              />
              <span className="text-[#6B655D] dark:text-[#A39B8E] leading-relaxed">
                <strong className="text-[#181715] dark:text-[#F4F0E8]">Compact Cloud Mode</strong>{' '}
                — skips unenhanced pixel backups &amp; media files over{' '}
                {Math.round(COMPACT_HEAVY_FILE_BYTES / (1024 * 1024))} MB so larger workspaces fit
                inside the {formatBytes(MAX_VAULT_CIPHER_BYTES)} cloud limit.
              </span>
            </label>

            <div className="flex items-start gap-2 text-[11px] leading-relaxed text-[#6B655D] dark:text-[#A39B8E]">
              <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#8C6B32] dark:text-[#C29B57]" />
              <span>
                Files are encrypted locally with AES-256-GCM before leaving your browser and stored persistently with no expiry. Nobody can overwrite this username without the matching key.
              </span>
            </div>

            <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
              {!confirmClearOpen ? (
                <button
                  type="button"
                  disabled={busy}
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
                    disabled={busy}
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
                disabled={busy || !hasWorkspaceContent || overHardLimit}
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
                disabled={busy}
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
