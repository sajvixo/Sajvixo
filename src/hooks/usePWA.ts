import { useCallback, useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import {
  detectInstallPlatform,
  type InstallGuidePlatform,
  type InstallPlatformInfo,
} from '../utils/pwaPlatform';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface PWAStoreState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
  offlineReady: boolean;
  platform: InstallPlatformInfo;
}

function checkIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches === true ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function checkIsInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function readInitialPlatform(): InstallPlatformInfo {
  if (typeof window === 'undefined') {
    return detectInstallPlatform('');
  }
  return detectInstallPlatform(window.navigator.userAgent, {
    isInIframe: checkIsInIframe(),
    maxTouchPoints: window.navigator.maxTouchPoints ?? 0,
  });
}

let storeInitialized = false;
let swRegistered = false;

let pwaState: PWAStoreState = {
  deferredPrompt: null,
  isInstalled: false,
  offlineReady: false,
  platform: readInitialPlatform(),
};

const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

function setPwaState(patch: Partial<PWAStoreState>): void {
  pwaState = { ...pwaState, ...patch };
  notifyListeners();
}

/**
 * Initializes global PWA listeners and registers the Service Worker once at app boot
 * so early `beforeinstallprompt` events on the landing page are never missed and are
 * shared across every install button (header, sidebar, and mobile drawer).
 */
export function initPWA(): void {
  if (typeof window === 'undefined') return;

  if (!storeInitialized) {
    storeInitialized = true;
    pwaState = {
      ...pwaState,
      isInstalled: checkIsStandalone(),
      platform: readInitialPlatform(),
    };

    window.addEventListener('beforeinstallprompt', (e: Event) => {
      e.preventDefault();
      setPwaState({ deferredPrompt: e as BeforeInstallPromptEvent });
    });

    window.addEventListener('appinstalled', () => {
      setPwaState({ isInstalled: true, deferredPrompt: null });
    });

    const standaloneQuery = window.matchMedia?.('(display-mode: standalone)');
    if (standaloneQuery) {
      const onDisplayModeChange = (ev: MediaQueryListEvent) => {
        if (ev.matches) {
          setPwaState({ isInstalled: true, deferredPrompt: null });
        }
      };
      if (typeof standaloneQuery.addEventListener === 'function') {
        standaloneQuery.addEventListener('change', onDisplayModeChange);
      }
    }
  }

  if (!swRegistered && 'serviceWorker' in navigator) {
    swRegistered = true;
    try {
      registerSW({
        immediate: true,
        onOfflineReady() {
          setPwaState({ offlineReady: true });
        },
        onRegisterError(err) {
          if (import.meta.env.DEV) {
            console.warn('[PWA] Service worker registration skipped:', err);
          }
        },
      });
    } catch {
      // Non-fatal in restricted sandboxed contexts
    }
  }
}

export async function triggerPWAInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const promptEvent = pwaState.deferredPrompt;
  if (!promptEvent) return 'unavailable';
  try {
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      setPwaState({ isInstalled: true, deferredPrompt: null });
      return 'accepted';
    }
    // A BeforeInstallPromptEvent can only be prompted once per Chrome spec
    setPwaState({ deferredPrompt: null });
    return 'dismissed';
  } catch {
    setPwaState({ deferredPrompt: null });
    return 'unavailable';
  }
}

export interface UsePWAInstallResult {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isInIframe: boolean;
  guidePlatform: InstallGuidePlatform;
  offlineReady: boolean;
  install: () => Promise<boolean>;
}

export function usePWAInstall(): UsePWAInstallResult {
  const [snapshot, setSnapshot] = useState<PWAStoreState>(() => {
    if (typeof window !== 'undefined' && !storeInitialized) {
      initPWA();
    }
    return pwaState;
  });

  useEffect(() => {
    initPWA();
    const sync = () => setSnapshot(pwaState);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const install = useCallback(async () => {
    const result = await triggerPWAInstall();
    return result === 'accepted';
  }, []);

  return {
    isInstallable: Boolean(snapshot.deferredPrompt),
    isInstalled: snapshot.isInstalled,
    isIOS: snapshot.platform.isIOS,
    isAndroid: snapshot.platform.isAndroid,
    isInIframe: snapshot.platform.isInIframe,
    guidePlatform: snapshot.platform.guidePlatform,
    offlineReady: snapshot.offlineReady,
    install,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

/**
 * Checks and requests browser persistent storage (`navigator.storage.persist()`)
 * so large offline IndexedDB workspaces are protected from automatic eviction.
 */
export function usePersistentStorage() {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    let active = true;
    if (typeof navigator === 'undefined' || !navigator.storage?.persisted) {
      return;
    }
    navigator.storage
      .persisted()
      .then((ok) => {
        if (active) setPersisted(ok);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const requestPersistence = useCallback(async (): Promise<boolean> => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      return false;
    }
    setRequesting(true);
    try {
      const granted = await navigator.storage.persist();
      setPersisted(granted);
      return granted;
    } catch {
      return false;
    } finally {
      setRequesting(false);
    }
  }, []);

  const supported =
    typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function';

  return {
    supported,
    persisted,
    requesting,
    requestPersistence,
  };
}
