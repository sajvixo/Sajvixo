import type { WorkspaceFile } from '../types/workspace';
import { sanitizeFileName, splitPath } from './archiveSecurity';

export function extractArchiveBaseName(archiveFileName: string): string {
  const withoutZip = archiveFileName.replace(/\.zip$/i, '').trim();
  const clean = sanitizeFileName(withoutZip || 'archive');
  return clean === 'untitled' ? 'archive' : clean;
}

export function collectExistingRootFolders(
  files: Pick<WorkspaceFile, 'folderPath'>[],
  explicitFolders: string[]
): Set<string> {
  const roots = new Set<string>();
  for (const f of files) {
    const first = f.folderPath.split('/').filter(Boolean)[0];
    if (first) roots.add(first.toLowerCase());
  }
  for (const folder of explicitFolders) {
    const first = folder.split('/').filter(Boolean)[0];
    if (first) roots.add(first.toLowerCase());
  }
  return roots;
}

export function deriveUniqueArchiveRootFolder(
  archiveFileName: string,
  existingRoots: Set<string>
): string {
  const base = extractArchiveBaseName(archiveFileName);
  if (!existingRoots.has(base.toLowerCase())) {
    return base;
  }

  let suffix = 2;
  while (existingRoots.has(`${base} (${suffix})`.toLowerCase())) {
    suffix += 1;
  }
  return `${base} (${suffix})`;
}

/**
 * Checks whether every file & folder inside the archive already shares a single
 * outer directory matching the archive's base name (case-insensitive), so we avoid
 * creating double-nested `holiday/holiday/img.jpg`.
 */
function shouldStripMatchingOuterFolder(
  files: Pick<WorkspaceFile, 'path'>[],
  folders: string[],
  baseName: string
): boolean {
  if (files.length === 0) return false;
  const targetPrefix = `${baseName.toLowerCase()}/`;

  const allFilesWrapped = files.every((f) =>
    f.path.toLowerCase().startsWith(targetPrefix)
  );
  if (!allFilesWrapped) return false;

  const allFoldersWrapped = folders.every((dir) => {
    const lower = dir.toLowerCase();
    return lower === baseName.toLowerCase() || lower.startsWith(targetPrefix);
  });

  return allFoldersWrapped;
}

export function scopeArchiveToFolder(
  extractedFiles: WorkspaceFile[],
  extractedFolders: string[],
  archiveFileName: string,
  existingFiles: Pick<WorkspaceFile, 'folderPath'>[],
  existingExplicitFolders: string[]
): {
  rootFolder: string;
  files: WorkspaceFile[];
  folders: string[];
} {
  const baseName = extractArchiveBaseName(archiveFileName);
  const existingRoots = collectExistingRootFolders(
    existingFiles,
    existingExplicitFolders
  );
  const rootFolder = deriveUniqueArchiveRootFolder(archiveFileName, existingRoots);

  const stripOuter = shouldStripMatchingOuterFolder(
    extractedFiles,
    extractedFolders,
    baseName
  );
  const stripLen = baseName.length + 1;

  const scopedFiles: WorkspaceFile[] = extractedFiles.map((file) => {
    const relativePath = stripOuter ? file.path.slice(stripLen) : file.path;
    const scopedPath = `${rootFolder}/${relativePath}`;
    const { folderPath, name } = splitPath(scopedPath);
    return {
      ...file,
      name,
      path: scopedPath,
      folderPath,
    };
  });

  const folderSet = new Set<string>([rootFolder]);
  for (const dir of extractedFolders) {
    if (stripOuter) {
      if (dir.toLowerCase() === baseName.toLowerCase()) {
        folderSet.add(rootFolder);
        continue;
      }
      const rel = dir.slice(stripLen);
      if (rel) folderSet.add(`${rootFolder}/${rel}`);
    } else if (dir) {
      folderSet.add(`${rootFolder}/${dir}`);
    }
  }

  return {
    rootFolder,
    files: scopedFiles,
    folders: Array.from(folderSet),
  };
}

export function mergeFolderLists(existing: string[], incoming: string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const dir of [...existing, ...incoming]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    merged.push(dir);
  }
  return merged;
}
