import { useCallback, useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let swRegistered = false;
let swOfflineReady = false;
const swListeners = new Set<(ready: boolean) => void>();

function ensureServiceWorkerRegistered(): void {
  if (swRegistered || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  swRegistered = true;
  try {
    registerSW({
      immediate: true,
      onOfflineReady() {
        swOfflineReady = true;
        swListeners.forEach((cb) => cb(true));
      },
      onRegisterError() {
        // Non-fatal in restricted iframe contexts
      },
    });
  } catch {
    // Non-fatal fallback
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [offlineReady, setOfflineReady] = useState(swOfflineReady);

  useEffect(() => {
    ensureServiceWorkerRegistered();

    const onReady = (ready: boolean) => setOfflineReady(ready);
    swListeners.add(onReady);
    if (swOfflineReady) setOfflineReady(true);

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      swListeners.delete(onReady);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  }, [deferredPrompt]);

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    offlineReady,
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
