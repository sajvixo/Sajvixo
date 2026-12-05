import { Download, Share, X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWA';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Suppress button when already running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Install SAJVIXO for offline use"
        className={`w-full flex items-center gap-2 rounded-lg border border-[#9E7B3E]/50 dark:border-[#C29B57]/50 bg-[#F3EFE6] dark:bg-[#24201A] px-3 py-2 text-xs font-medium text-[#7E602D] dark:text-[#E2C282] hover:bg-[#EAE3D5] dark:hover:bg-[#2E2921] transition-colors ${
          compact ? 'justify-center' : ''
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {!compact && <span className="truncate">Install Offline App</span>}
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Install SAJVIXO on iOS"
          className={`w-full flex items-center gap-2 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#221F1A] px-3 py-2 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] transition-colors ${
            compact ? 'justify-center' : ''
          }`}
        >
          <Share className="h-3.5 w-3.5 shrink-0 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
          {!compact && <span className="truncate">Install on iOS</span>}
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install SAJVIXO on iPhone or iPad"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          >
            <div className="w-full max-w-sm rounded-2xl border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#1B1916] p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-serif text-xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                  Install for Offline Use
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close instructions"
                  className="p-1 rounded-lg text-[#6B655D] hover:bg-[#EFE9DD] dark:text-[#A39B8E] dark:hover:bg-[#2A2620]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="mt-3 space-y-2 text-sm text-[#6B655D] dark:text-[#A39B8E] list-decimal list-inside">
                <li>
                  Tap the <strong className="text-[#181715] dark:text-[#F4F0E8]">Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap{' '}
                  <strong className="text-[#181715] dark:text-[#F4F0E8]">Add to Home Screen</strong>.
                </li>
                <li>Open SAJVIXO anytime — your saved files stay available offline.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-lg bg-[#181715] dark:bg-[#C29B57] py-2 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
