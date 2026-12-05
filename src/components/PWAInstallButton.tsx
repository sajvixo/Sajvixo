import { Check, Copy, Download, ExternalLink, MonitorSmartphone, MoreVertical, Share, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePWAInstall } from '../hooks/usePWA';

interface PWAInstallButtonProps {
  compact?: boolean;
  variant?: 'sidebar' | 'header';
}

export function PWAInstallButton({ compact = false, variant = 'sidebar' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, guidePlatform, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuide(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGuide]);

  // Suppress button when already running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      setInstalling(true);
      try {
        const accepted = await install();
        if (accepted) {
          setShowGuide(false);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }
    setShowGuide(true);
  };

  const currentUrl = typeof window !== 'undefined' ? window.location.href : '/';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  const buttonLabel = isInstallable
    ? installing
      ? 'Installing…'
      : 'Install App'
    : isIOS
      ? 'Install on iOS'
      : 'Install App';

  const Icon = isIOS && !isInstallable ? Share : Download;

  const buttonClass =
    variant === 'header'
      ? isInstallable
        ? 'inline-flex items-center gap-1.5 rounded-lg border border-[#9E7B3E]/70 dark:border-[#C29B57]/70 bg-[#F3EFE6] dark:bg-[#262119] px-2.5 sm:px-3.5 py-2 text-xs sm:text-sm font-medium text-[#6F5323] dark:text-[#E7C98B] hover:bg-[#EAE3D5] dark:hover:bg-[#312B21] transition-colors whitespace-nowrap shrink-0'
        : 'inline-flex items-center gap-1.5 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#1E1B17] px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors whitespace-nowrap shrink-0'
      : isInstallable
        ? `w-full flex items-center gap-2 rounded-lg border border-[#9E7B3E]/60 dark:border-[#C29B57]/60 bg-[#F3EFE6] dark:bg-[#24201A] px-3 py-2 text-xs font-medium text-[#7E602D] dark:text-[#E2C282] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2921] transition-colors ${
            compact ? 'justify-center' : ''
          }`
        : `w-full flex items-center gap-2 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#221F1A] px-3 py-2 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors ${
            compact ? 'justify-center' : ''
          }`;

  const renderGuideBody = () => {
    if (guidePlatform === 'iframe') {
      return (
        <div className="mt-3 space-y-3 text-sm text-[#6B655D] dark:text-[#A39B8E]">
          <p>
            Chrome only allows installing apps from a full browser tab, not inside an embedded
            preview frame.
          </p>
          <ol className="space-y-2 list-decimal list-inside">
            <li>
              Open <strong className="text-[#181715] dark:text-[#F4F0E8]">SAJVIXO</strong> in its
              own Chrome tab below.
            </li>
            <li>
              Tap <strong className="text-[#181715] dark:text-[#F4F0E8]">Install App</strong> in the
              top bar (or Chrome&apos;s{' '}
              <strong className="text-[#181715] dark:text-[#F4F0E8]">⋮ → Install app</strong>).
            </li>
          </ol>
          <div className="pt-1 flex flex-col gap-2">
            <a
              href={currentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-3 py-2.5 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90 transition-opacity"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open in New Chrome Tab
            </a>
            <button
              type="button"
              onClick={() => void handleCopyUrl()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-3 py-2 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] transition-colors"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                  App Link Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy App Link
                </>
              )}
            </button>
          </div>
        </div>
      );
    }

    if (guidePlatform === 'ios') {
      return (
        <ol className="mt-3 space-y-2.5 text-sm text-[#6B655D] dark:text-[#A39B8E] list-decimal list-inside">
          <li>
            Tap the <strong className="text-[#181715] dark:text-[#F4F0E8]">Share</strong> button in
            Safari&apos;s toolbar.
          </li>
          <li>
            Scroll down and tap{' '}
            <strong className="text-[#181715] dark:text-[#F4F0E8]">Add to Home Screen</strong>.
          </li>
          <li>
            Tap <strong className="text-[#181715] dark:text-[#F4F0E8]">Add</strong> — SAJVIXO opens
            full-screen and keeps your saved files offline.
          </li>
        </ol>
      );
    }

    if (guidePlatform === 'android') {
      return (
        <ol className="mt-3 space-y-2.5 text-sm text-[#6B655D] dark:text-[#A39B8E] list-decimal list-inside">
          <li>
            Tap Chrome&apos;s{' '}
            <span className="inline-flex items-center align-middle rounded border border-[#D8D0C2] dark:border-[#34302A] px-1 py-0.5 text-[#181715] dark:text-[#F4F0E8]">
              <MoreVertical className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">three-dot menu</span>
            </span>{' '}
            menu at the top-right corner.
          </li>
          <li>
            Tap <strong className="text-[#181715] dark:text-[#F4F0E8]">Add to Home screen</strong>{' '}
            → <strong className="text-[#181715] dark:text-[#F4F0E8]">Install</strong> (or{' '}
            <strong className="text-[#181715] dark:text-[#F4F0E8]">Install app</strong>).
          </li>
          <li>
            Launch SAJVIXO right from your app drawer — your offline library stays local on this
            phone.
          </li>
        </ol>
      );
    }

    if (guidePlatform === 'desktop-chrome') {
      return (
        <ol className="mt-3 space-y-2.5 text-sm text-[#6B655D] dark:text-[#A39B8E] list-decimal list-inside">
          <li>
            Click the <strong className="text-[#181715] dark:text-[#F4F0E8]">Install icon</strong>{' '}
            on the right side of Chrome&apos;s address bar.
          </li>
          <li>
            Or open Chrome&apos;s{' '}
            <strong className="text-[#181715] dark:text-[#F4F0E8]">⋮ menu</strong> →{' '}
            <strong className="text-[#181715] dark:text-[#F4F0E8]">Cast, save, and share</strong> →{' '}
            <strong className="text-[#181715] dark:text-[#F4F0E8]">Install page as app</strong>.
          </li>
          <li>
            SAJVIXO will open in its own dedicated app window with full offline support.
          </li>
        </ol>
      );
    }

    return (
      <p className="mt-3 text-sm text-[#6B655D] dark:text-[#A39B8E]">
        Open this link in <strong className="text-[#181715] dark:text-[#F4F0E8]">Google Chrome</strong>{' '}
        or <strong className="text-[#181715] dark:text-[#F4F0E8]">Microsoft Edge</strong> (or Safari
        on iPhone/iPad) and click <strong className="text-[#181715] dark:text-[#F4F0E8]">Install App</strong>{' '}
        to add SAJVIXO directly to your device.
      </p>
    );
  };

  return (
    <>
      <button
        type="button"
        disabled={installing}
        onClick={() => void handleClick()}
        title="Install SAJVIXO as an offline app on your device"
        aria-label={buttonLabel}
        data-pwa-install-ready={isInstallable ? 'true' : 'false'}
        className={buttonClass}
      >
        <Icon
          className={`h-3.5 w-3.5 shrink-0 ${
            isInstallable ? '' : 'text-[#8C6B32] dark:text-[#C29B57]'
          }`}
          aria-hidden="true"
        />
        {variant === 'header' ? (
          <>
            <span className="sm:hidden">{installing ? '…' : 'Install'}</span>
            <span className="hidden sm:inline">{buttonLabel}</span>
          </>
        ) : (
          !compact && <span className="truncate">{buttonLabel}</span>
        )}
      </button>

      {showGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install SAJVIXO on your device"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowGuide(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          >
            <div className="w-full max-w-sm rounded-2xl border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#1B1916] p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D8D0C2] dark:border-[#3A352E] bg-[#F3EFE6] dark:bg-[#24201A]">
                    <MonitorSmartphone
                      className="h-4 w-4 text-[#8C6B32] dark:text-[#C29B57]"
                      aria-hidden="true"
                    />
                  </div>
                  <div>
                    <h3 className="font-serif text-xl font-medium leading-tight text-[#181715] dark:text-[#F4F0E8]">
                      Install SAJVIXO App
                    </h3>
                    <p className="text-[11px] text-[#6B655D] dark:text-[#A39B8E]">
                      Offline standalone workspace
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install instructions"
                  className="p-1 rounded-lg text-[#6B655D] hover:bg-[#EFE9DD] dark:text-[#A39B8E] dark:hover:bg-[#2A2620]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {renderGuideBody()}

              {guidePlatform !== 'iframe' && (
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="mt-5 w-full rounded-lg bg-[#181715] dark:bg-[#C29B57] py-2 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90 transition-opacity"
                >
                  Got it
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
