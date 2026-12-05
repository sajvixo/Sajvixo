import type {
  ArchiveSecurityReport,
  ArchiveSecurityWarning,
  FolderNode,
  MediaCategory,
  WorkspaceFile,
} from '../types/workspace';

export const SOFT_ARCHIVE_WARNING_BYTES = 150 * 1024 * 1024; // 150 MB warning
export const HARD_ARCHIVE_LIMIT_BYTES = 500 * 1024 * 1024; // 500 MB safety ceiling for browser RAM
export const MAX_ENTRY_COUNT_WARNING = 2000;
export const MAX_ENTRY_COUNT_LIMIT = 8000;
export const DECOMPRESSION_BOMB_RATIO = 120;
export const DECOMPRESSION_BOMB_MIN_BYTES = 10 * 1024 * 1024; // 10 MB

export interface SanitizedPathResult {
  safe: boolean;
  sanitizedPath: string;
  isSystemNoise: boolean;
  reason?: string;
}

export function sanitizeArchivePath(rawPath: string): SanitizedPathResult {
  if (!rawPath || typeof rawPath !== 'string') {
    return { safe: false, sanitizedPath: '', isSystemNoise: false, reason: 'Empty path' };
  }

  // Reject null bytes or control characters
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    return {
      safe: false,
      sanitizedPath: '',
      isSystemNoise: false,
      reason: 'Contains control characters',
    };
  }

  // Normalize slashes and trim leading slashes
  const normalized = rawPath.replace(/\\/g, '/');

  // Block Windows drive letters or UNC paths or explicit leading slashes pointing outside
  if (/^[a-zA-Z]:/.test(normalized) || normalized.startsWith('//')) {
    return {
      safe: false,
      sanitizedPath: '',
      isSystemNoise: false,
      reason: 'Absolute drive or UNC path blocked',
    };
  }

  const rawSegments = normalized.split('/');
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    if (!seg || seg === '.') {
      continue;
    }
    if (seg === '..') {
      return {
        safe: false,
        sanitizedPath: '',
        isSystemNoise: false,
        reason: 'Directory traversal ("..") blocked',
      };
    }
    // Strip characters unsafe on common filesystems while preserving readability
    const cleaned = seg.replace(/[<>:"|?*]/g, '_').trim();
    if (cleaned) {
      cleanSegments.push(cleaned);
    }
  }

  if (cleanSegments.length === 0) {
    return { safe: false, sanitizedPath: '', isSystemNoise: false, reason: 'Root-only path' };
  }

  const sanitizedPath = cleanSegments.join('/');
  const isSystemNoise =
    cleanSegments[0] === '__MACOSX' ||
    cleanSegments[cleanSegments.length - 1] === '.DS_Store' ||
    cleanSegments[cleanSegments.length - 1] === 'Thumbs.db';

  return {
    safe: true,
    sanitizedPath,
    isSystemNoise,
  };
}

export function sanitizeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'untitled';
  }
  return cleaned;
}

export interface EntrySizeInfo {
  path: string;
  compressedSize: number;
  uncompressedSize: number;
}

export function validateArchiveLimits(entries: EntrySizeInfo[]): ArchiveSecurityReport {
  const warnings: ArchiveSecurityWarning[] = [];
  const blockedEntries: string[] = [];
  let totalUncompressedSize = 0;
  let totalCompressedSize = 0;
  let maxCompressionRatio = 1;
  let valid = true;

  if (entries.length > MAX_ENTRY_COUNT_LIMIT) {
    valid = false;
    warnings.push({
      code: 'ENTRY_LIMIT',
      message: `Archive contains ${entries.length.toLocaleString()} entries, exceeding the safe browser limit of ${MAX_ENTRY_COUNT_LIMIT.toLocaleString()}.`,
    });
  } else if (entries.length > MAX_ENTRY_COUNT_WARNING) {
    warnings.push({
      code: 'ENTRY_LIMIT',
      message: `Large archive with ${entries.length.toLocaleString()} entries. Extraction may take a moment.`,
    });
  }

  for (const entry of entries) {
    const pathCheck = sanitizeArchivePath(entry.path);
    if (!pathCheck.safe) {
      blockedEntries.push(entry.path);
      warnings.push({
        code: 'PATH_TRAVERSAL',
        entryPath: entry.path,
        message: `Blocked unsafe archive entry "${entry.path}": ${pathCheck.reason}.`,
      });
      continue;
    }

    totalUncompressedSize += Math.max(0, entry.uncompressedSize);
    totalCompressedSize += Math.max(0, entry.compressedSize);

    if (entry.compressedSize > 0 && entry.uncompressedSize > DECOMPRESSION_BOMB_MIN_BYTES) {
      const ratio = entry.uncompressedSize / entry.compressedSize;
      if (ratio > maxCompressionRatio) {
        maxCompressionRatio = ratio;
      }
      if (ratio > DECOMPRESSION_BOMB_RATIO) {
        valid = false;
        blockedEntries.push(entry.path);
        warnings.push({
          code: 'DECOMPRESSION_BOMB',
          entryPath: entry.path,
          message: `Suspicious compression ratio (${Math.round(ratio)}:1) detected on "${pathCheck.sanitizedPath}". Extraction halted for safety.`,
        });
      }
    }
  }

  if (totalUncompressedSize > HARD_ARCHIVE_LIMIT_BYTES) {
    valid = false;
    warnings.push({
      code: 'OVERSIZED_ARCHIVE',
      message: `Uncompressed size (${formatBytes(totalUncompressedSize)}) exceeds the ${formatBytes(HARD_ARCHIVE_LIMIT_BYTES)} browser safety limit.`,
    });
  } else if (totalUncompressedSize > SOFT_ARCHIVE_WARNING_BYTES) {
    warnings.push({
      code: 'OVERSIZED_ARCHIVE',
      message: `Large archive (${formatBytes(totalUncompressedSize)}). Browser memory performance may vary on mobile devices.`,
    });
  }

  return {
    valid,
    warnings,
    blockedEntries,
    totalUncompressedSize,
    totalCompressedSize,
    maxCompressionRatio,
  };
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'bmp', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac']);
const TEXT_EXTS = new Set([
  'txt',
  'json',
  'md',
  'markdown',
  'csv',
  'xml',
  'yaml',
  'yml',
  'log',
  'js',
  'ts',
  'tsx',
  'jsx',
  'css',
  'html',
  'svg',
]);

export function getFileExtension(filename: string): string {
  const base = filename.split('/').pop() ?? filename;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx + 1).toLowerCase();
}

export function detectMediaCategory(filename: string): MediaCategory {
  const ext = getFileExtension(filename);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXTS.has(ext)) return 'text';
  if (ext === 'zip') return 'archive';
  return 'other';
}

const MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  m4v: 'video/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  xml: 'application/xml',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/typescript',
  zip: 'application/zip',
};

export function getMimeType(filename: string): string {
  const ext = getFileExtension(filename);
  return MIME_MAP[ext] || 'application/octet-stream';
}

const ACTIVE_MARKUP_EXTS = new Set(['html', 'htm', 'xhtml', 'xml', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css']);

/**
 * Strips executable markup (<script>, <foreignObject>, embedded frames, inline on* handlers,
 * and javascript:/data:text/html URIs) from untrusted SVG files before building same-origin blob URLs.
 */
export function sanitizeSvgMarkup(rawSvg: string): string {
  return rawSvg
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?\s*>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/<(?:iframe|object|embed|applet)\b[^>]*\/?\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:text\/html)[^"]*"|'\s*(?:javascript:|vbscript:|data:text\/html)[^']*')/gi,
      ''
    );
}

/**
 * Returns a non-executable MIME type for same-origin preview blob URLs so untrusted
 * HTML/XML/JS files cannot run scripts if opened directly in a new tab.
 */
export function getSafePreviewMimeType(filename: string, fallbackMime?: string): string {
  const ext = getFileExtension(filename);
  if (ACTIVE_MARKUP_EXTS.has(ext)) {
    return 'text/plain;charset=utf-8';
  }
  const detected = getMimeType(filename);
  if (detected !== 'application/octet-stream') return detected;
  const fb = (fallbackMime || '').toLowerCase();
  if (fb.includes('html') || fb.includes('javascript') || fb.includes('xml')) {
    return 'text/plain;charset=utf-8';
  }
  return fallbackMime || 'application/octet-stream';
}

/** Forces active web files (SVG/HTML/JS/XML) to download as opaque binary blobs. */
export function getSafeDownloadMimeType(filename: string, fallbackMime?: string): string {
  const ext = getFileExtension(filename);
  if (ext === 'svg' || ACTIVE_MARKUP_EXTS.has(ext)) {
    return 'application/octet-stream';
  }
  return getSafePreviewMimeType(filename, fallbackMime);
}

/** Creates a hardened Blob for same-origin preview URLs, sanitizing untrusted SVG bytes. */
export function createSafePreviewBlob(
  bytes: Uint8Array,
  filename: string,
  fallbackMime?: string
): Blob {
  const ext = getFileExtension(filename);
  const safeMime = getSafePreviewMimeType(filename, fallbackMime);
  if (ext === 'svg' || safeMime === 'image/svg+xml') {
    const rawText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const cleaned = sanitizeSvgMarkup(rawText);
    return new Blob([cleaned], { type: 'image/svg+xml;charset=utf-8' });
  }
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return new Blob([bytes.buffer], { type: safeMime });
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: safeMime });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${exp === 0 ? Math.round(value) : value.toFixed(value >= 10 ? 1 : 2)} ${units[exp]}`;
}

export function splitPath(fullPath: string): { folderPath: string; name: string } {
  const idx = fullPath.lastIndexOf('/');
  if (idx === -1) {
    return { folderPath: '', name: fullPath };
  }
  return {
    folderPath: fullPath.slice(0, idx),
    name: fullPath.slice(idx + 1),
  };
}

export function buildFolderTree(
  files: Pick<WorkspaceFile, 'folderPath' | 'size'>[],
  explicitFolders: string[] = []
): FolderNode {
  const root: FolderNode = {
    name: 'All Files',
    path: '',
    fileCount: files.length,
    totalSize: files.reduce((acc, f) => acc + f.size, 0),
    children: [],
  };

  const nodeMap = new Map<string, FolderNode>();
  nodeMap.set('', root);

  const ensureFolder = (folderPath: string): FolderNode => {
    if (!folderPath) return root;
    const existing = nodeMap.get(folderPath);
    if (existing) return existing;

    const parts = folderPath.split('/').filter(Boolean);
    let currentPath = '';
    let parent = root;

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let node = nodeMap.get(currentPath);
      if (!node) {
        node = {
          name: part,
          path: currentPath,
          fileCount: 0,
          totalSize: 0,
          children: [],
        };
        nodeMap.set(currentPath, node);
        parent.children.push(node);
      }
      parent = node;
    }
    return parent;
  };

  for (const folder of explicitFolders) {
    const check = sanitizeArchivePath(folder);
    if (check.safe && !check.isSystemNoise) {
      ensureFolder(check.sanitizedPath);
    }
  }

  for (const file of files) {
    if (!file.folderPath) continue;
    const parts = file.folderPath.split('/').filter(Boolean);
    let currentPath = '';
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const node = ensureFolder(currentPath);
      node.fileCount += 1;
      node.totalSize += file.size;
    }
  }

  const sortTree = (node: FolderNode) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    node.children.forEach(sortTree);
  };
  sortTree(root);

  return root;
}

export function filterAndSortFiles(
  files: WorkspaceFile[],
  options: {
    currentFolder: string;
    includeSubfolders: boolean;
    searchQuery: string;
    categoryFilter: MediaCategory | 'all';
    sortBy: 'name' | 'size' | 'type' | 'date';
    sortDir: 'asc' | 'desc';
  }
): WorkspaceFile[] {
  const q = options.searchQuery.trim().toLowerCase();

  const filtered = files.filter((file) => {
    if (options.currentFolder) {
      if (options.includeSubfolders) {
        const prefix = `${options.currentFolder}/`;
        if (file.folderPath !== options.currentFolder && !file.folderPath.startsWith(prefix)) {
          return false;
        }
      } else if (file.folderPath !== options.currentFolder) {
        return false;
      }
    } else if (!options.includeSubfolders && file.folderPath !== '') {
      return false;
    }

    if (options.categoryFilter !== 'all' && file.category !== options.categoryFilter) {
      return false;
    }

    if (q) {
      const hay = `${file.name} ${file.path} ${file.extension}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  const dir = options.sortDir === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    if (options.sortBy === 'size') {
      return (a.size - b.size) * dir;
    }
    if (options.sortBy === 'date') {
      return (a.lastModified - b.lastModified) * dir;
    }
    if (options.sortBy === 'type') {
      const cmp = a.extension.localeCompare(b.extension) || a.name.localeCompare(b.name);
      return cmp * dir;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true }) * dir;
  });
}

export function computeUpdatedPath(
  currentFolderPath: string,
  newName: string,
  targetFolderPath?: string
): { path: string; folderPath: string; name: string } {
  const cleanName = sanitizeFileName(newName);
  const folder = targetFolderPath !== undefined ? targetFolderPath : currentFolderPath;
  const cleanFolder = folder
    .split('/')
    .map((s) => sanitizeFileName(s))
    .filter((s) => s && s !== 'untitled')
    .join('/');
  const path = cleanFolder ? `${cleanFolder}/${cleanName}` : cleanName;
  return { path, folderPath: cleanFolder, name: cleanName };
}
