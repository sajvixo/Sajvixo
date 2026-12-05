import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createProgressThrottler,
  formatTransferStats,
  isTransientNetworkError,
  raceWithAbortAndTimeout,
  retryTransient,
  runConcurrentIndices,
} from './transferPool';

test('runConcurrentIndices bounds active concurrency and processes all items', async () => {
  let active = 0;
  let peak = 0;
  const visited: number[] = [];

  await runConcurrentIndices(12, 3, async (idx) => {
    active += 1;
    if (active > peak) peak = active;
    await new Promise((r) => setTimeout(r, 8 + (idx % 3) * 4));
    visited.push(idx);
    active -= 1;
  });

  assert.ok(peak <= 3 && peak >= 2, `Expected peak concurrency 2..3, got ${peak}`);
  assert.equal(visited.length, 12);
  assert.deepEqual(
    [...visited].sort((a, b) => a - b),
    Array.from({ length: 12 }, (_, i) => i)
  );
});

test('runConcurrentIndices stops scheduling immediately on AbortSignal', async () => {
  const controller = new AbortController();
  let started = 0;

  await assert.rejects(() =>
    runConcurrentIndices(
      50,
      2,
      async (idx) => {
        started += 1;
        if (idx === 1) controller.abort();
        await new Promise((r) => setTimeout(r, 10));
      },
      controller.signal
    )
  );

  assert.ok(started < 10, `Expected early abort, started ${started}`);
});

test('retryTransient retries flaky network errors and skips permission/quota errors', async () => {
  let attempts = 0;
  const ok = await retryTransient(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('503 UNAVAILABLE: transient transport reset');
      return 'done';
    },
    { maxAttempts: 3, baseDelayMs: 5 }
  );
  assert.equal(ok, 'done');
  assert.equal(attempts, 3);

  assert.equal(isTransientNetworkError(new Error('PERMISSION_DENIED')), false);
  assert.equal(isTransientNetworkError(new Error('RESOURCE_EXHAUSTED: quota exceeded')), false);
  assert.equal(isTransientNetworkError(new Error('DEADLINE_EXCEEDED')), true);

  let permAttempts = 0;
  await assert.rejects(() =>
    retryTransient(
      async () => {
        permAttempts += 1;
        throw new Error('Missing or insufficient permissions');
      },
      { maxAttempts: 3, baseDelayMs: 5 }
    )
  );
  assert.equal(permAttempts, 1);
});

test('createProgressThrottler limits rapid ticks while flushing phase changes and 100%', () => {
  let now = 0;
  const emitted: Array<{ phase: string; percent: number }> = [];
  const emit = createProgressThrottler(
    (v) => emitted.push(v),
    100,
    () => now
  );

  emit({ phase: 'uploading', percent: 10 });
  now = 20;
  emit({ phase: 'uploading', percent: 15 }); // throttled
  now = 50;
  emit({ phase: 'uploading', percent: 20 }); // throttled
  now = 110;
  emit({ phase: 'uploading', percent: 25 }); // allowed
  now = 120;
  emit({ phase: 'finalizing', percent: 96 }); // phase change -> immediate
  now = 125;
  emit({ phase: 'finalizing', percent: 100 }); // terminal -> immediate

  assert.deepEqual(emitted, [
    { phase: 'uploading', percent: 10 },
    { phase: 'uploading', percent: 25 },
    { phase: 'finalizing', percent: 96 },
    { phase: 'finalizing', percent: 100 },
  ]);
});

test('formatTransferStats renders clean MB/s and ETA after warmup', () => {
  assert.equal(formatTransferStats(1024 * 1024, 10 * 1024 * 1024, 200), '');
  const fast = formatTransferStats(10 * 1024 * 1024, 50 * 1024 * 1024, 2000);
  assert.equal(fast, '5.0 MB/s · ~8s left');
  const longer = formatTransferStats(2 * 1024 * 1024, 202 * 1024 * 1024, 1000);
  assert.equal(longer, '2.0 MB/s · ~1m 40s left');
});

test('raceWithAbortAndTimeout rejects immediately on AbortSignal and enforces timeout', async () => {
  assert.equal(
    isTransientNetworkError(new Error('Free daily write units per project exceeded')),
    false
  );

  const controller = new AbortController();
  const never = new Promise<string>(() => {});
  const t0 = Date.now();
  setTimeout(() => controller.abort(), 15);
  await assert.rejects(
    () => raceWithAbortAndTimeout(never, { signal: controller.signal, timeoutMs: 5000 }),
    /cancelled/i
  );
  assert.ok(Date.now() - t0 < 500, 'Expected immediate cancellation');

  await assert.rejects(
    () =>
      raceWithAbortAndTimeout(new Promise<string>(() => {}), {
        timeoutMs: 25,
        timeoutMessage: 'Custom stall message',
      }),
    /Custom stall message/
  );

  const ok = await raceWithAbortAndTimeout(Promise.resolve('fast'), { timeoutMs: 500 });
  assert.equal(ok, 'fast');
});
