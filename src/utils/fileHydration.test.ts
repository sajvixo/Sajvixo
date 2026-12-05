import assert from 'node:assert/strict';
import test from 'node:test';
import { getHydrationBudget, HydrationLruCache } from './fileHydration';

test('getHydrationBudget tightens RAM cap on mobile and low-memory devices', () => {
  const mobile = getHydrationBudget({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile Safari/537.36',
    deviceMemory: 8,
    isMobileViewport: true,
  });
  assert.equal(mobile.isLowMemory, true);
  assert.equal(mobile.maxEntries, 6);
  assert.equal(mobile.maxBytes, 48 * 1024 * 1024);

  const lowRamDesktop = getHydrationBudget({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/125.0.0.0',
    deviceMemory: 4,
    isMobileViewport: false,
  });
  assert.equal(lowRamDesktop.isLowMemory, true);

  const desktop = getHydrationBudget({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/125.0.0.0',
    deviceMemory: 16,
    hardwareConcurrency: 10,
    isMobileViewport: false,
  });
  assert.equal(desktop.isLowMemory, false);
  assert.equal(desktop.maxEntries, 14);
  assert.equal(desktop.maxBytes, 128 * 1024 * 1024);
});

test('HydrationLruCache evicts least-recently-used unpinned files when entry or byte budget is exceeded', () => {
  const MB = 1024 * 1024;
  const cache = new HydrationLruCache({ maxEntries: 3, maxBytes: 20 * MB });

  assert.deepEqual(cache.put({ id: 'a', bytes: 6 * MB, hasOriginal: false, blobUrl: 'blob:a' }), []);
  assert.deepEqual(cache.put({ id: 'b', bytes: 6 * MB, hasOriginal: false, blobUrl: 'blob:b' }), []);
  assert.deepEqual(cache.put({ id: 'c', bytes: 6 * MB, hasOriginal: false, blobUrl: 'blob:c' }), []);

  // Touch 'a' so 'b' becomes LRU
  cache.touch('a');

  const evicted1 = cache.put({ id: 'd', bytes: 6 * MB, hasOriginal: false, blobUrl: 'blob:d' });
  assert.deepEqual(evicted1.map((e) => e.id), ['b']);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.getStats().totalBytes, 18 * MB);

  // Pin 'c' so adding a big 14 MB file evicts 'a' and 'd' rather than 'c'
  cache.setPinned('preview', ['c']);
  const evicted2 = cache.put({ id: 'big', bytes: 14 * MB, hasOriginal: true, blobUrl: 'blob:big' });
  assert.deepEqual(evicted2.map((e) => e.id), ['a', 'd']);
  assert.equal(cache.has('c'), true);
  assert.equal(cache.has('big'), true);
  assert.equal(cache.getStats().totalBytes, 20 * MB);

  // Unpinning and calling evictIfNeeded updates cleanly on budget drop
  cache.setPinned('preview', []);
  const evicted3 = cache.updateBudget({ maxEntries: 1, maxBytes: 15 * MB });
  assert.deepEqual(evicted3.map((e) => e.id), ['c']);
  assert.equal(cache.getStats().count, 1);
});

test('HydrationLruCache protects newly inserted item even if larger than maxBytes', () => {
  const MB = 1024 * 1024;
  const cache = new HydrationLruCache({ maxEntries: 4, maxBytes: 10 * MB });

  cache.put({ id: 'small1', bytes: 4 * MB, hasOriginal: false });
  cache.put({ id: 'small2', bytes: 4 * MB, hasOriginal: false });

  // Single 80 MB video should evict older unpinned entries but stay resident itself
  const evicted = cache.put({ id: 'video', bytes: 80 * MB, hasOriginal: false });
  assert.deepEqual(evicted.map((e) => e.id), ['small1', 'small2']);
  assert.equal(cache.has('video'), true);
  assert.equal(cache.getStats().count, 1);
});
