import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFolderTree,
  computeUpdatedPath,
  detectMediaCategory,
  filterAndSortFiles,
  formatBytes,
  getSafeDownloadMimeType,
  getSafePreviewMimeType,
  sanitizeArchivePath,
  sanitizeSvgMarkup,
  validateArchiveLimits,
} from './archiveSecurity';
import type { WorkspaceFile } from '../types/workspace';

test('sanitizeArchivePath blocks traversal, absolute paths, and control characters', () => {
  assert.equal(sanitizeArchivePath('../etc/passwd').safe, false);
  assert.equal(sanitizeArchivePath('folder/../../secret.txt').safe, false);
  assert.equal(sanitizeArchivePath('C:\\Windows\\System32\\cmd.exe').safe, false);
  assert.equal(sanitizeArchivePath('//server/share/file.txt').safe, false);
  assert.equal(sanitizeArchivePath('bad\x00file.txt').safe, false);

  const validNested = sanitizeArchivePath('/atelier/photos/lookbook-01.jpg');
  assert.equal(validNested.safe, true);
  assert.equal(validNested.sanitizedPath, 'atelier/photos/lookbook-01.jpg');
  assert.equal(validNested.isSystemNoise, false);

  const macNoise = sanitizeArchivePath('__MACOSX/atelier/._photo.jpg');
  assert.equal(macNoise.safe, true);
  assert.equal(macNoise.isSystemNoise, true);
});

test('validateArchiveLimits catches decompression bombs and oversized archives', () => {
  const normal = validateArchiveLimits([
    { path: 'photos/a.jpg', compressedSize: 500_000, uncompressedSize: 520_000 },
    { path: 'notes/readme.txt', compressedSize: 400, uncompressedSize: 1_200 },
  ]);
  assert.equal(normal.valid, true);
  assert.equal(normal.warnings.length, 0);

  const zipBomb = validateArchiveLimits([
    { path: 'bomb.bin', compressedSize: 100_000, uncompressedSize: 50_000_000 },
  ]);
  assert.equal(zipBomb.valid, false);
  assert.ok(zipBomb.warnings.some((w) => w.code === 'DECOMPRESSION_BOMB'));
});

test('detectMediaCategory and formatBytes handle supported formats', () => {
  assert.equal(detectMediaCategory('lookbook.WEBP'), 'image');
  assert.equal(detectMediaCategory('reel.mp4'), 'video');
  assert.equal(detectMediaCategory('ambient.wav'), 'audio');
  assert.equal(detectMediaCategory('catalogue.pdf'), 'pdf');
  assert.equal(detectMediaCategory('manifest.json'), 'text');
  assert.equal(detectMediaCategory('archive.bin'), 'other');

  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.50 KB');
  assert.equal(formatBytes(12 * 1024 * 1024), '12.0 MB');
});

test('buildFolderTree and filterAndSortFiles handle nested directories accurately', () => {
  const sampleFiles: WorkspaceFile[] = [
    {
      id: '1',
      name: 'courtyard.jpg',
      path: 'atelier/photos/courtyard.jpg',
      folderPath: 'atelier/photos',
      extension: 'jpg',
      size: 2048,
      category: 'image',
      mimeType: 'image/jpeg',
      lastModified: 100,
      data: new Uint8Array(),
    },
    {
      id: '2',
      name: 'notes.txt',
      path: 'atelier/notes.txt',
      folderPath: 'atelier',
      extension: 'txt',
      size: 512,
      category: 'text',
      mimeType: 'text/plain',
      lastModified: 200,
      data: new Uint8Array(),
    },
  ];

  const tree = buildFolderTree(sampleFiles, ['atelier/empty-folder']);
  assert.equal(tree.fileCount, 2);
  assert.equal(tree.children[0].name, 'atelier');
  assert.equal(tree.children[0].fileCount, 2);
  assert.equal(tree.children[0].children.length, 2);

  const filtered = filterAndSortFiles(sampleFiles, {
    currentFolder: 'atelier',
    includeSubfolders: true,
    searchQuery: 'court',
    categoryFilter: 'image',
    sortBy: 'name',
    sortDir: 'asc',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, '1');

  const renamed = computeUpdatedPath('atelier/photos', 'sunset?.jpg');
  assert.equal(renamed.name, 'sunset_.jpg');
  assert.equal(renamed.path, 'atelier/photos/sunset_.jpg');
});

test('sanitizeSvgMarkup strips executable scripts, frames, handlers, and active URIs', () => {
  const dirty =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
    '<script>alert(2)</script>' +
    '<foreignObject><body>bad</body></foreignObject>' +
    '<iframe src="https://example.com"></iframe>' +
    '<a xlink:href="javascript:alert(3)"><circle cx="10" cy="10" r="5" onclick="alert(4)"/></a>' +
    '</svg>';
  const cleaned = sanitizeSvgMarkup(dirty);
  assert.ok(!/<script/i.test(cleaned));
  assert.ok(!/<foreignObject/i.test(cleaned));
  assert.ok(!/<iframe/i.test(cleaned));
  assert.ok(!/onload=/i.test(cleaned));
  assert.ok(!/onclick=/i.test(cleaned));
  assert.ok(!/javascript:/i.test(cleaned));
  assert.ok(/<circle cx="10" cy="10" r="5"\/>/.test(cleaned));
});

test('safe preview and download MIME types neutralize active web markup', () => {
  assert.equal(getSafePreviewMimeType('index.html'), 'text/plain;charset=utf-8');
  assert.equal(getSafePreviewMimeType('bundle.js'), 'text/plain;charset=utf-8');
  assert.equal(getSafePreviewMimeType('feed.xml'), 'text/plain;charset=utf-8');
  assert.equal(getSafePreviewMimeType('photo.jpg'), 'image/jpeg');
  assert.equal(getSafePreviewMimeType('vector.svg'), 'image/svg+xml');
  assert.equal(getSafePreviewMimeType('unknown.bin', 'text/html'), 'text/plain;charset=utf-8');

  assert.equal(getSafeDownloadMimeType('vector.svg'), 'application/octet-stream');
  assert.equal(getSafeDownloadMimeType('page.html'), 'application/octet-stream');
  assert.equal(getSafeDownloadMimeType('script.js'), 'application/octet-stream');
  assert.equal(getSafeDownloadMimeType('photo.jpg'), 'image/jpeg');
});
