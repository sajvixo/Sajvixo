import type { AppSection } from '../types/workspace';
import { PWAInstallButton } from './PWAInstallButton';

interface NavbarProps {
  activeSection: AppSection;
  onNavigate: (section: AppSection, anchorId?: string) => void;
  onUploadTrigger: () => void;
}

export function Navbar({ activeSection, onNavigate, onUploadTrigger }: NavbarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#E5DFD3] dark:border-[#2C2924] bg-[#FAF8F4]/95 dark:bg-[#141311]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 sm:gap-8 px-3 sm:px-6 lg:px-10 py-3 sm:py-3.5">
        {/* Zone 1: Single-line Brand Wordmark + Emblem */}
        <button
          type="button"
          onClick={() => onNavigate('landing')}
          className="inline-flex items-center gap-2 sm:gap-2.5 font-serif text-xl sm:text-2xl font-semibold tracking-[0.12em] sm:tracking-[0.14em] text-[#181715] dark:text-[#F4F0E8] hover:text-[#9E7B3E] dark:hover:text-[#C29B57] transition-colors whitespace-nowrap shrink-0"
        >
          <img
            src="/assets/aistudio/file_000000006ba08208ac12dd7d49f96ee8_1004d4ed.png"
            alt="SAJVIXO logo"
            className="h-8 w-8 sm:h-9 sm:w-9 rounded-full object-cover border border-[#D8D0C2] dark:border-[#3A352E] bg-[#FAF8F4] shrink-0"
          />
          <span>SAJVIXO</span>
        </button>

        {/* Zone 2: 4 concise single-line navigation links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-[#6B655D] dark:text-[#A8A093]"
        >
          <button
            type="button"
            onClick={() => onNavigate('landing', 'features')}
            className="hover:text-[#181715] dark:hover:text-[#F4F0E8] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Features
          </button>
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:underline underline-offset-4 ${
              activeSection === 'dashboard'
                ? 'text-[#181715] dark:text-[#F4F0E8] underline'
                : 'hover:text-[#181715] dark:hover:text-[#F4F0E8]'
            }`}
          >
            Dashboard
          </button>
          <button
            type="button"
            onClick={() => onNavigate('workspace')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:underline underline-offset-4 ${
              activeSection === 'workspace'
                ? 'text-[#181715] dark:text-[#F4F0E8] underline'
                : 'hover:text-[#181715] dark:hover:text-[#F4F0E8]'
            }`}
          >
            Workspace
          </button>
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:underline underline-offset-4 ${
              activeSection === 'studio'
                ? 'text-[#181715] dark:text-[#F4F0E8] underline'
                : 'hover:text-[#181715] dark:hover:text-[#F4F0E8]'
            }`}
          >
            Slideshow
          </button>
        </nav>

        {/* Zone 3: Install App + primary CTA */}
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton variant="header" />
          {activeSection === 'landing' ? (
            <button
              type="button"
              onClick={() => onNavigate('workspace')}
              className="px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] hover:bg-[#2C2A26] dark:hover:bg-[#D4AE6A] transition-colors whitespace-nowrap shrink-0"
            >
              Open Workspace
            </button>
          ) : (
            <button
              type="button"
              onClick={onUploadTrigger}
              className="px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] hover:bg-[#2C2A26] dark:hover:bg-[#D4AE6A] transition-colors whitespace-nowrap shrink-0"
            >
              Upload ZIP
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
