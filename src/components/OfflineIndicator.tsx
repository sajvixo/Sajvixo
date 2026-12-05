import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWA';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg border border-[#9E7B3E]/40 bg-[#181715] dark:bg-[#26221B] px-3.5 py-2 text-xs font-medium text-[#FAF8F4] shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 text-[#E2C282] shrink-0" aria-hidden="true" />
      <span>Offline Mode — Saved workspace files remain available locally.</span>
    </div>
  );
}
