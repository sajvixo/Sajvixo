import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkspaceFile } from '../types/workspace';
import {
  deriveUniqueArchiveRootFolder,
  mergeFolderLists,
  scopeArchiveToFolder,
} from './archiveMerge.ts';

function makeStubFile(path: string): WorkspaceFile {
  const idx = path.lastIndexOf('/');
  const folderPath = idx === -1 ? '' : path.slice(0, idx);
  const name = idx === -1 ? path : path.slice(idx + 1);
  return {
    id: `id-${path}`,
    name,
    path,
    folderPath,
    extension: name.split('.').pop() || '',
    size: 100,
    category: 'image',
    mimeType: 'image/jpeg',
    lastModified: 1,
    data: new Uint8Array([1, 2, 3]),
  };
}

test('deriveUniqueArchiveRootFolder deduplicates existing root folders case-insensitively', () => {
  const existing = new Set(['vacation', 'vacation (2)']);
  assert.equal(deriveUniqueArchiveRootFolder('Vacation.zip', existing), 'Vacation (3)');
  assert.equal(deriveUniqueArchiveRootFolder('studio-pack.zip', existing), 'studio-pack');
});

test('scopeArchiveToFolder places flat and nested files into an archive-named folder', () => {
  const incoming = [makeStubFile('hero.jpg'), makeStubFile('raw/shot.png')];
  const scoped = scopeArchiveToFolder(
    incoming,
    ['raw'],
    'Autumn Shoot.zip',
    [],
    []
  );

  assert.equal(scoped.rootFolder, 'Autumn Shoot');
  assert.deepEqual(
    scoped.files.map((f) => f.path),
    ['Autumn Shoot/hero.jpg', 'Autumn Shoot/raw/shot.png']
  );
  assert.deepEqual(
    scoped.files.map((f) => f.folderPath),
    ['Autumn Shoot', 'Autumn Shoot/raw']
  );
  assert.ok(scoped.folders.includes('Autumn Shoot'));
  assert.ok(scoped.folders.includes('Autumn Shoot/raw'));
});

test('scopeArchiveToFolder avoids double-nesting when ZIP wraps files in same folder name', () => {
  const incoming = [makeStubFile('SummerTrip/beach.jpg'), makeStubFile('SummerTrip/day1/cafe.jpg')];
  const scoped = scopeArchiveToFolder(
    incoming,
    ['SummerTrip', 'SummerTrip/day1'],
    'SummerTrip.zip',
    [],
    []
  );

  assert.equal(scoped.rootFolder, 'SummerTrip');
  assert.deepEqual(
    scoped.files.map((f) => f.path),
    ['SummerTrip/beach.jpg', 'SummerTrip/day1/cafe.jpg']
  );
});

test('scopeArchiveToFolder merges second upload into deduplicated folder without overwriting first', () => {
  const existing = [makeStubFile('SummerTrip/beach.jpg')];
  const incoming = [makeStubFile('SummerTrip/sunset.jpg')];
  const scoped = scopeArchiveToFolder(
    incoming,
    ['SummerTrip'],
    'SummerTrip.zip',
    existing,
    ['SummerTrip']
  );

  assert.equal(scoped.rootFolder, 'SummerTrip (2)');
  assert.deepEqual(
    scoped.files.map((f) => f.path),
    ['SummerTrip (2)/sunset.jpg']
  );
  assert.deepEqual(mergeFolderLists(['SummerTrip'], scoped.folders), [
    'SummerTrip',
    'SummerTrip (2)',
  ]);
});
