export type AppSection = 'landing' | 'dashboard' | 'workspace' | 'studio';

export type ThemeMode = 'light' | 'dark';

export type MediaCategory =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'text'
  | 'archive'
  | 'other';

export type SlideTransition = 'fade' | 'zoom' | 'dissolve' | 'slide';

export type AspectRatio = '16:9' | '9:16' | '1:1';

export type SlideshowTemplateId =
  | 'cinematic-memories'
  | 'minimal-gallery'
  | 'travel-diary'
  | 'photo-story'
  | 'instagram-reel'
  | 'elegant-wedding';

export type EnhancePreset = 'natural' | 'crisp' | 'warm' | 'vivid';

export interface WorkspaceFile {
  id: string;
  name: string;
  path: string;
  folderPath: string;
  extension: string;
  size: number;
  compressedSize?: number;
  category: MediaCategory;
  mimeType: string;
  lastModified: number;
  data: Uint8Array;
  blobUrl?: string;
  originalData?: Uint8Array;
  originalSize?: number;
  enhancedPreset?: EnhancePreset;
}

export interface FolderNode {
  name: string;
  path: string;
  fileCount: number;
  totalSize: number;
  children: FolderNode[];
}

export interface ArchiveSecurityWarning {
  code:
    | 'PATH_TRAVERSAL'
    | 'OVERSIZED_ARCHIVE'
    | 'DECOMPRESSION_BOMB'
    | 'ENTRY_LIMIT'
    | 'SKIPPED_SYSTEM';
  message: string;
  entryPath?: string;
}

export interface ArchiveSecurityReport {
  valid: boolean;
  warnings: ArchiveSecurityWarning[];
  blockedEntries: string[];
  totalUncompressedSize: number;
  totalCompressedSize: number;
  maxCompressionRatio: number;
}

export interface SlideItem {
  id: string;
  fileId: string;
  name: string;
  url: string;
  duration: number;
  transition: SlideTransition;
  caption?: string;
  width?: number;
  height?: number;
  luminance?: number;
}

export interface AudioTrack {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  size: number;
  data?: Uint8Array;
}

export interface WorkspacePreferences {
  viewMode: 'grid' | 'list';
  sortBy: 'name' | 'size' | 'type' | 'date';
  sortDir: 'asc' | 'desc';
  includeSubfolders: boolean;
  defaultSlideDuration: number;
  defaultAspectRatio: AspectRatio;
  sidebarCollapsed: boolean;
  autoEnhanceOnUpload: boolean;
}

export interface ExtractionProgress {
  phase: 'reading' | 'validating' | 'extracting' | 'enhancing' | 'saving' | 'complete';
  percent: number;
  processedFiles: number;
  totalFiles: number;
  currentFile: string;
  archiveIndex?: number;
  totalArchives?: number;
  archiveName?: string;
}

export interface RecentArchiveRecord {
  id: string;
  archiveName: string;
  fileCount: number;
  totalSize: number;
  openedAt: number;
  foldersCount: number;
}

export interface SavedSlideshowRecord {
  id: string;
  title: string;
  templateId: SlideshowTemplateId;
  aspectRatio: AspectRatio;
  slideCount: number;
  totalDuration: number;
  updatedAt: number;
  previewImageUrl?: string;
  slides: Array<{
    id: string;
    fileId: string;
    name: string;
    duration: number;
    transition: SlideTransition;
    caption?: string;
    width?: number;
    height?: number;
    luminance?: number;
  }>;
  musicVolume: number;
}

export interface SlideshowTemplate {
  id: SlideshowTemplateId;
  name: string;
  description: string;
  aspectRatio: AspectRatio;
  defaultDuration: number;
  transitions: SlideTransition[];
  frameStyle: 'matte' | 'cinematic' | 'gold-hairline' | 'clean';
  showCaptions: boolean;
}
