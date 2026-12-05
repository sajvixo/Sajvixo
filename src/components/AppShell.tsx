import { ReactNode, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  Film,
  FolderArchive,
  HardDrive,
  Home,
  LayoutDashboard,
  Menu,
  Moon,
  Radio,
  ShieldCheck,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import type { AppSection, ThemeMode } from '../types/workspace';
import { formatBytes } from '../utils/archiveSecurity';
import { usePersistentStorage, usePWAInstall } from '../hooks/usePWA';
import { PWAInstallButton } from './PWAInstallButton';

interface AppShellProps {
  activeSection: AppSection;
  sidebarCollapsed: boolean;
  theme: ThemeMode;
  fileCount: number;
  slideCount: number;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  linkedVaultUsername: string | null;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onNavigate: (section: AppSection) => void;
  onUploadTrigger: () => void;
  onOpenCloudVault: () => void;
  onOpenBeam?: () => void;
  children: ReactNode;
}

export function AppShell({
  activeSection,
  sidebarCollapsed,
  theme,
  fileCount,
  slideCount,
  storageUsedBytes,
  storageQuotaBytes,
  linkedVaultUsername,
  onToggleSidebar,
  onToggleTheme,
  onNavigate,
  onUploadTrigger,
  onOpenCloudVault,
  onOpenBeam,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { offlineReady } = usePWAInstall();
  const { supported: persistSupported, persisted, requesting, requestPersistence } =
    usePersistentStorage();

  const navItems: Array<{
    id: AppSection;
    label: string;
    icon: typeof LayoutDashboard;
    count?: number;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'workspace', label: 'ZIP Workspace', icon: FolderArchive, count: fileCount },
    { id: 'studio', label: 'Slideshow Studio', icon: Film, count: slideCount },
  ];

  const renderNavContent = (isMobile = false) => {
    const compact = !isMobile && sidebarCollapsed;
    return (
      <div className="flex h-full flex-col justify-between p-3">
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={onUploadTrigger}
            title="Upload ZIP archive"
            className={`w-full flex items-center gap-2.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] px-3 py-2.5 text-sm font-medium hover:opacity-90 transition-opacity ${
              compact ? 'justify-center' : ''
            }`}
          >
            <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!compact && <span className="whitespace-nowrap">Upload ZIP</span>}
          </button>

          <div className="pt-3 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onNavigate(item.id);
                    setMobileMenuOpen(false);
                  }}
                  title={item.label}
                  className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-[#EAE3D5] dark:bg-[#2A2620] text-[#181715] dark:text-[#F4F0E8]'
                      : 'text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#23201B] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
                  } ${compact ? 'justify-center' : ''}`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {!compact && <span className="truncate">{item.label}</span>}
                  </span>
                  {!compact && item.count !== undefined && item.count > 0 && (
                    <span className="text-xs font-mono tabular-nums text-[#8C6B32] dark:text-[#C29B57]">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2 border-t border-[#E5DFD3] dark:border-[#2C2924] pt-3">
          <button
            type="button"
            onClick={() => {
              onOpenCloudVault();
              setMobileMenuOpen(false);
            }}
            title={
              linkedVaultUsername
                ? `Cloud Vault (${linkedVaultUsername})`
                : 'Open Cloud Vault'
            }
            className={`w-full flex items-center justify-between gap-2 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#221F1A] px-3 py-2 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors ${
              compact ? 'justify-center' : ''
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Cloud className="h-3.5 w-3.5 shrink-0 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
              {!compact && <span className="truncate">Cloud Vault</span>}
            </span>
            {!compact && linkedVaultUsername && (
              <span className="max-w-[78px] truncate font-mono text-[10px] text-[#8C6B32] dark:text-[#C29B57]">
                @{linkedVaultUsername}
              </span>
            )}
          </button>

          {onOpenBeam && (
            <button
              type="button"
              onClick={() => {
                onOpenBeam();
                setMobileMenuOpen(false);
              }}
              title="Direct Phone ↔ Laptop P2P Beam"
              className={`w-full flex items-center justify-between gap-2 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#221F1A] px-3 py-2 text-xs font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors ${
                compact ? 'justify-center' : ''
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Radio className="h-3.5 w-3.5 shrink-0 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                {!compact && <span className="truncate">P2P Beam (QR)</span>}
              </span>
              {!compact && (
                <span className="font-mono text-[10px] text-[#8C6B32] dark:text-[#C29B57]">
                  Direct
                </span>
              )}
            </button>
          )}

          <PWAInstallButton compact={compact} />

          {!compact && (
            <div className="rounded-lg border border-[#E5DFD3]/80 dark:border-[#2C2924] bg-[#FAF8F4]/70 dark:bg-[#141311]/60 px-2.5 py-2 text-xs text-[#6B655D] dark:text-[#A39B8E] space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#181715] dark:text-[#F4F0E8]">
                  <HardDrive className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                  Saved Offline
                </span>
                {(persisted || offlineReady) && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-[#7E602D] dark:text-[#E2C282]">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    {persisted ? 'Locked' : 'Ready'}
                  </span>
                )}
              </div>
              <p className="font-mono text-[11px] tabular-nums">
                {formatBytes(storageUsedBytes)}
                {storageQuotaBytes > 0 ? ` / ${formatBytes(storageQuotaBytes)}` : ' stored'}
              </p>
              {persistSupported && persisted === false && (
                <button
                  type="button"
                  disabled={requesting}
                  onClick={() => void requestPersistence()}
                  className="w-full rounded-md border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] px-2 py-1 text-[10px] font-medium text-[#181715] dark:text-[#F4F0E8] hover:border-[#9E7B3E] dark:hover:border-[#C29B57] transition-colors disabled:opacity-50"
                >
                  {requesting ? 'Protecting...' : 'Keep Saved Offline'}
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme'}
            aria-label={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme'}
            className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#23201B] hover:text-[#181715] dark:hover:text-[#F4F0E8] transition-colors ${
              compact ? 'justify-center' : ''
            }`}
          >
            {theme === 'light' ? (
              <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Sun className="h-4 w-4 shrink-0 text-[#C29B57]" aria-hidden="true" />
            )}
            {!compact && (
              <span className="whitespace-nowrap">
                {theme === 'light' ? 'Dark Theme' : 'Light Theme'}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigate('landing');
              setMobileMenuOpen(false);
            }}
            title="Back to Home"
            className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[#6B655D] dark:text-[#A39B8E] hover:bg-[#F3EFE6] dark:hover:bg-[#23201B] hover:text-[#181715] dark:hover:text-[#F4F0E8] transition-colors ${
              compact ? 'justify-center' : ''
            }`}
          >
            <Home className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!compact && <span className="whitespace-nowrap">Homepage</span>}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-[calc(100vh-61px)] bg-[#FAF8F4] dark:bg-[#141311]">
      {/* Desktop Collapsible Sidebar */}
      <aside
        aria-label="Creative studio sidebar"
        className={`hidden md:flex flex-col shrink-0 md:sticky md:top-[61px] md:h-[calc(100vh-61px)] border-r border-[#E5DFD3] dark:border-[#2C2924] bg-[#F7F3EB] dark:bg-[#181613] transition-[width] duration-200 relative ${
          sidebarCollapsed ? 'w-[68px]' : 'w-[232px]'
        }`}
      >
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="absolute -right-3 top-4 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-[#E5DFD3] dark:border-[#34302A] bg-[#FAF8F4] dark:bg-[#221F1B] text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8] shadow-xs"
        >
          {sidebarCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <ChevronLeft className="h-3.5 w-3.5" />
          )}
        </button>

        {renderNavContent(false)}
      </aside>

      {/* Mobile Drawer Bar */}
      <div className="flex flex-1 flex-col min-w-0">
        <div className="flex md:hidden items-center justify-between border-b border-[#E5DFD3] dark:border-[#2C2924] bg-[#F7F3EB] dark:bg-[#181613] px-4 py-2">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open studio navigation menu"
            className="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm font-medium text-[#181715] dark:text-[#F4F0E8] hover:bg-[#EAE3D5] dark:hover:bg-[#2A2620]"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
            <span>Menu</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className={`px-2.5 py-1 rounded text-xs font-medium ${
                activeSection === 'dashboard'
                  ? 'bg-[#181715] text-white dark:bg-[#C29B57] dark:text-[#141311]'
                  : 'text-[#6B655D] dark:text-[#A39B8E]'
              }`}
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => onNavigate('workspace')}
              className={`px-2.5 py-1 rounded text-xs font-medium ${
                activeSection === 'workspace'
                  ? 'bg-[#181715] text-white dark:bg-[#C29B57] dark:text-[#141311]'
                  : 'text-[#6B655D] dark:text-[#A39B8E]'
              }`}
            >
              Files
            </button>
            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className={`px-2.5 py-1 rounded text-xs font-medium ${
                activeSection === 'studio'
                  ? 'bg-[#181715] text-white dark:bg-[#C29B57] dark:text-[#141311]'
                  : 'text-[#6B655D] dark:text-[#A39B8E]'
              }`}
            >
              Studio
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex md:hidden">
            <div
              className="fixed inset-0 bg-black/50"
              onClick={() => setMobileMenuOpen(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 w-64 bg-[#F7F3EB] dark:bg-[#181613] border-r border-[#E5DFD3] dark:border-[#2C2924] flex flex-col">
              <div className="flex items-center justify-between border-b border-[#E5DFD3] dark:border-[#2C2924] px-4 py-3">
                <span className="inline-flex items-center gap-2 font-serif text-lg font-semibold tracking-wider text-[#181715] dark:text-[#F4F0E8]">
                  <img
                    src="/assets/aistudio/file_000000006ba08208ac12dd7d49f96ee8_1004d4ed.png"
                    alt="SAJVIXO logo"
                    className="h-7 w-7 rounded-full object-cover border border-[#D8D0C2] dark:border-[#3A352E] bg-[#FAF8F4]"
                  />
                  SAJVIXO
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="p-1.5 rounded-lg text-[#6B655D] dark:text-[#A39B8E]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">{renderNavContent(true)}</div>
            </div>
          </div>
        )}

        <main className="flex-1 min-w-0">{children}</main>
      </div>
    </div>
  );
}
