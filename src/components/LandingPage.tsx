import { motion } from 'motion/react';
import {
  ArrowRight,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { AppSection } from '../types/workspace';

interface LandingPageProps {
  onOpenWorkspace: () => void;
  onOpenDashboard: () => void;
  onOpenStudio: () => void;
  onLoadSample: () => void;
  onNavigate: (section: AppSection, anchorId?: string) => void;
}

const WORKFLOW_STEPS = [
  '01. Upload',
  '02. Unpack',
  '03. Explore',
  '04. Arrange',
  '05. Create',
];

export function LandingPage({
  onOpenWorkspace,
  onOpenDashboard,
  onOpenStudio,
  onLoadSample,
}: LandingPageProps) {
  const scrollToFeatures = () => {
    const el = document.getElementById('features');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="bg-[#FAF8F4] dark:bg-[#141311] text-[#181715] dark:text-[#F4F0E8]">
      {/* Hero Section */}
      <section className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-10 pt-10 pb-16 lg:pt-16 lg:pb-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            >
              <p className="text-xs font-medium tracking-[0.2em] text-[#8C6B32] dark:text-[#C29B57] uppercase">
                Unpack · Arrange · Create
              </p>

              <h1
                className="mt-4 font-serif font-medium tracking-tight text-[#181715] dark:text-[#F4F0E8] text-balance leading-[1.05]"
                style={{ fontSize: 'clamp(2.5rem, 4.4vw, 4.15rem)' }}
              >
                Your files. Your creative space.
              </h1>

              <p className="mt-5 max-w-xl text-base sm:text-lg leading-relaxed text-[#6B655D] dark:text-[#B5ADA0]">
                SAJVIXO turns compressed archives into a serene creative studio directly inside your
                browser. Extract nested ZIP folders, inspect photography, audio, video, and
                documents, organize assets, and compose editorial slideshows without uploading
                private files to external servers.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={onOpenWorkspace}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-sm font-medium hover:bg-[#2E2B27] dark:hover:bg-[#D5AF6B] transition-colors whitespace-nowrap shrink-0"
                >
                  Open Workspace
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={scrollToFeatures}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white/80 dark:bg-[#1E1C19] text-[#181715] dark:text-[#F4F0E8] text-sm font-medium hover:bg-[#F3EFE6] dark:hover:bg-[#27241F] transition-colors whitespace-nowrap shrink-0"
                >
                  Explore Features
                </button>

                <button
                  type="button"
                  onClick={onLoadSample}
                  className="px-3 py-2 text-sm font-medium text-[#8C6B32] dark:text-[#C29B57] hover:underline underline-offset-4 whitespace-nowrap shrink-0"
                >
                  Try Sample Archive
                </button>
              </div>

              <div className="mt-10 pt-6 border-t border-[#E5DFD3] dark:border-[#2C2924] flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#6B655D] dark:text-[#A39B8E]">
                <span>Local Web Worker Extraction</span>
                <span aria-hidden="true">·</span>
                <span>IndexedDB Persistence</span>
                <span aria-hidden="true">·</span>
                <span>Browser Video Export</span>
              </div>
            </motion.div>
          </div>

          {/* Animated Workspace Preview */}
          <div className="lg:col-span-6 flex">
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              className="relative w-full overflow-hidden rounded-2xl border border-[#E5DFD3] dark:border-[#2E2B26] bg-[#F3EFE6] dark:bg-[#1C1A17] p-3 sm:p-4 flex flex-col justify-between"
            >
              <div className="relative flex-1 min-h-[300px] lg:min-h-[420px] overflow-hidden rounded-xl bg-[#E8E1D5] dark:bg-[#24211D]">
                <img
                  src="/src/assets/images/hero_atelier_workspace_1796193348142.jpg"
                  alt="SAJVIXO sunlit creative workspace with camera, art monograph, and drafting tools"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#181715]/80 via-[#181715]/20 to-transparent" />

                <div className="absolute bottom-4 left-4 right-4 sm:bottom-6 sm:left-6 sm:right-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div className="rounded-xl border border-white/20 bg-[#181715]/80 backdrop-blur-md px-4 py-3 text-[#FAF8F4] max-w-sm">
                    <p className="text-[11px] font-mono tracking-wider text-[#D9B97E]">
                      botanical-monograph.zip · 14 files
                    </p>
                    <p className="mt-1 font-serif text-lg font-medium leading-snug">
                      Unpacked off-thread with thumbnails cached offline
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={onOpenDashboard}
                    className="self-start sm:self-end rounded-lg bg-[#FAF8F4] px-3.5 py-2 text-xs font-medium text-[#181715] hover:bg-[#F3EFE6] transition-colors whitespace-nowrap shrink-0"
                  >
                    Open Dashboard
                  </button>
                </div>
              </div>

              {/* Animated Stage Strip */}
              <div className="mt-3 grid grid-cols-3 gap-2.5">
                {[
                  {
                    src: '/src/assets/images/sample_twilight_bougainvillea_1796438860010.jpg',
                    label: 'twilight-bougainvillea.jpg',
                    meta: '4.0s · Zoom',
                  },
                  {
                    src: '/src/assets/images/sample_orange_gerbera_1796438856949.jpg',
                    label: 'orange-gerbera.jpg',
                    meta: '3.5s · Dissolve',
                  },
                  {
                    src: '/src/assets/images/sample_crimson_rose_1796438856490.jpg',
                    label: 'crimson-rose.jpg',
                    meta: '4.5s · Fade',
                  },
                ].map((item, idx) => (
                  <motion.div
                    key={item.label}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: 0.2 + idx * 0.08 }}
                    className="group rounded-lg border border-[#E5DFD3] dark:border-[#2E2B26] bg-white dark:bg-[#23201C] p-1.5"
                  >
                    <div className="aspect-[4/3] overflow-hidden rounded-md bg-[#EAE4D8] dark:bg-[#2C2822]">
                      <img
                        src={item.src}
                        alt={item.label}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    </div>
                    <p className="mt-1.5 truncate text-[11px] font-medium text-[#181715] dark:text-[#F4F0E8]">
                      {item.label}
                    </p>
                    <p className="text-[10px] font-mono text-[#6B655D] dark:text-[#A39B8E] tabular-nums">
                      {item.meta}
                    </p>
                  </motion.div>
                ))}
              </div>
            </motion.div>
          </div>
        </div>
      </section>

      {/* Editorial Workflow Strip */}
      <section
        id="workflow"
        className="border-y border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/70 dark:bg-[#191714]"
      >
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-10 py-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span className="text-xs font-medium tracking-[0.16em] uppercase text-[#8C6B32] dark:text-[#C29B57]">
              Creative Pipeline
            </span>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {WORKFLOW_STEPS.map((step, i) => (
                <div key={step} className="flex items-center gap-6">
                  <span className="font-serif text-lg sm:text-xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                    {step}
                  </span>
                  {i < WORKFLOW_STEPS.length - 1 && (
                    <span className="text-[#B8AE9E] dark:text-[#575148]" aria-hidden="true">
                      →
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Asymmetric Feature Sections */}
      <section id="features" className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-10 py-16 lg:py-24">
        <div className="max-w-2xl">
          <p className="text-xs font-medium tracking-[0.18em] uppercase text-[#8C6B32] dark:text-[#C29B57]">
            Built for Quiet Precision
          </p>
          <h2 className="mt-3 font-serif text-3xl sm:text-4xl font-medium tracking-tight text-[#181715] dark:text-[#F4F0E8] text-balance">
            Everything needed to unpack archives and direct visual stories in one tab.
          </h2>
        </div>

        <div className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Feature 01 — Wide */}
          <div className="lg:col-span-7 rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-7 sm:p-8 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-4">
                <span className="font-serif text-xl text-[#8C6B32] dark:text-[#C29B57]">
                  01. Browser-Native Extraction
                </span>
                <ShieldCheck className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
              </div>
              <h3 className="mt-3 font-serif text-2xl sm:text-3xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                Streamed in Web Workers with Archive Security
              </h3>
              <p className="mt-3 text-sm sm:text-base leading-relaxed text-[#6B655D] dark:text-[#B5ADA0] max-w-2xl">
                Upload multi-folder ZIP bundles via drag-and-drop or file picker. SAJVIXO unpacks
                entries off the main thread with progress feedback, blocks path traversal attempts,
                checks decompression bomb ratios, and persists your workspace inside IndexedDB.
              </p>
            </div>
            <div className="mt-6 pt-5 border-t border-[#E5DFD3] dark:border-[#2C2924] flex flex-wrap items-center justify-between gap-4">
              <span className="text-xs text-[#6B655D] dark:text-[#A39B8E]">
                Path sanitization · Ratio inspection · Honest memory ceilings
              </span>
              <button
                type="button"
                onClick={onOpenWorkspace}
                className="text-sm font-medium text-[#181715] dark:text-[#F4F0E8] hover:text-[#8C6B32] dark:hover:text-[#C29B57] transition-colors whitespace-nowrap shrink-0"
              >
                Open Extractor →
              </button>
            </div>
          </div>

          {/* Feature 02 — Visual Media Preview */}
          <div className="lg:col-span-5 rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/60 dark:bg-[#1E1C19] p-7 sm:p-8 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-4">
                <span className="font-serif text-xl text-[#8C6B32] dark:text-[#C29B57]">
                  02. Media Previewing
                </span>
                <ImageIcon className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
              </div>
              <h3 className="mt-3 font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                Instant Inspection Across Formats
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#6B655D] dark:text-[#B5ADA0]">
                Inspect JPG, PNG, WEBP, GIF, MP4, WEBM, MP3, WAV, PDF, JSON, and TXT directly
                without leaving the workspace.
              </p>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <div className="aspect-[4/3] overflow-hidden rounded-lg bg-[#E5DFD3] dark:bg-[#2A2722]">
                <img
                  src="/src/assets/images/sample_golden_hibiscus_1796438858589.jpg"
                  alt="Golden sunset hibiscus macro photograph"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] overflow-hidden rounded-lg bg-[#E5DFD3] dark:bg-[#2A2722]">
                <img
                  src="/src/assets/images/sample_indigo_pansy_1796438861811.jpg"
                  alt="Royal indigo velvet pansy macro photograph"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
            </div>
          </div>

          {/* Feature 03 — Tactile Organization */}
          <div className="lg:col-span-5 rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/60 dark:bg-[#1E1C19] p-7 sm:p-8 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-4">
                <span className="font-serif text-xl text-[#8C6B32] dark:text-[#C29B57]">
                  03. Tactile Organization
                </span>
                <FolderOpen className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
              </div>
              <h3 className="mt-3 font-serif text-2xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                Browse, Rename, Filter, Rebuild
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#6B655D] dark:text-[#B5ADA0]">
                Navigate nested directories with interactive breadcrumbs, switch between thumbnail
                grids and compact lists, search across subdirectories, rename or move items, and
                repack selected assets into a fresh ZIP archive.
              </p>
            </div>
            <div className="mt-6 flex items-center gap-4 text-xs font-mono text-[#6B655D] dark:text-[#A39B8E]">
              <span className="inline-flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                Multi-select & Context Menu
              </span>
            </div>
          </div>

          {/* Feature 04 — Slideshow Studio */}
          <div className="lg:col-span-7 rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-7 sm:p-8 flex flex-col justify-between">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
              <div className="md:col-span-7">
                <div className="flex items-center gap-2.5">
                  <Film className="h-5 w-5 text-[#8C6B32] dark:text-[#C29B57]" aria-hidden="true" />
                  <span className="font-serif text-xl text-[#8C6B32] dark:text-[#C29B57]">
                    04. Creative Slideshow Studio
                  </span>
                </div>
                <h3 className="mt-3 font-serif text-2xl sm:text-3xl font-medium text-[#181715] dark:text-[#F4F0E8]">
                  Editorial Templates & Magic Arrange
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[#6B655D] dark:text-[#B5ADA0]">
                  Sequence selected photographs along a drag-and-drop timeline, set per-slide
                  durations and transitions, balance soundtrack volume, choose 16:9, 9:16, or 1:1
                  ratios, apply six curated templates, or export directly as browser-encoded video.
                </p>
                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={onOpenStudio}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] text-[#FAF8F4] dark:text-[#141311] text-sm font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    Open Slideshow Studio
                  </button>
                </div>
              </div>
              <div className="md:col-span-5">
                <div className="aspect-square overflow-hidden rounded-xl border border-[#E5DFD3] dark:border-[#2E2B26] bg-[#EAE4D8] dark:bg-[#26231F]">
                  <img
                    src="/src/assets/images/sample_striped_rose_1796438859567.jpg"
                    alt="Crimson and cream striped rose featured in Slideshow Studio"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Minimal Footer */}
      <footer className="border-t border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/50 dark:bg-[#11100E]">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-10 py-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
          <div className="flex items-center gap-3.5">
            <img
              src="/assets/aistudio/file_000000006ba08208ac12dd7d49f96ee8_1004d4ed.png"
              alt="SAJVIXO brand emblem"
              className="h-12 w-12 rounded-full object-cover border border-[#D8D0C2] dark:border-[#3A352E] bg-[#FAF8F4] shrink-0"
            />
            <div>
              <p className="font-serif text-xl font-semibold tracking-[0.14em] text-[#181715] dark:text-[#F4F0E8]">
                SAJVIXO
              </p>
              <p className="mt-0.5 text-xs text-[#6B655D] dark:text-[#A39B8E]">
                Unpack. Arrange. Create. · Private browser-local processing.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-sm text-[#6B655D] dark:text-[#A39B8E]">
            <button
              type="button"
              onClick={onOpenDashboard}
              className="hover:text-[#181715] dark:hover:text-[#F4F0E8] transition-colors"
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={onOpenWorkspace}
              className="hover:text-[#181715] dark:hover:text-[#F4F0E8] transition-colors"
            >
              ZIP Workspace
            </button>
            <button
              type="button"
              onClick={onOpenStudio}
              className="hover:text-[#181715] dark:hover:text-[#F4F0E8] transition-colors"
            >
              Slideshow Studio
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
