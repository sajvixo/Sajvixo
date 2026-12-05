/**
 * Bounded concurrency, transient retry, and progress-throttling utilities
 * for smooth, high-throughput ZIP and Cloud Vault transfers.
 */

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('operation was cancelled') || msg.includes('abort');
}

export function isTransientNetworkError(err: unknown): boolean {
  if (!err || isAbortError(err)) return false;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  // Never retry auth/permission, validation, or hard quota exhaustion
  if (
    msg.includes('permission_denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('free daily read units') ||
    msg.includes('free daily write units') ||
    msg.includes('invalid-argument')
  ) {
    return false;
  }
  return (
    msg.includes('unavailable') ||
    msg.includes('deadline-exceeded') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('internal') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('connection reset') ||
    msg.includes('transport')
  );
}

export async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error('Cloud Vault operation was cancelled. Your previous saved vault is untouched.');
  }
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new Error('Cloud Vault operation was cancelled. Your previous saved vault is untouched.')
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Races an async call that ignores AbortSignal (such as Firestore SDK writes/reads stuck in
 * internal exponential backoff) against immediate AbortSignal cancellation and a bounded timeout.
 */
export async function raceWithAbortAndTimeout<T>(
  promise: Promise<T>,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    abortMessage?: string;
    timeoutMessage?: string;
  } = {}
): Promise<T> {
  const abortMessage =
    options.abortMessage ??
    'Cloud Vault operation was cancelled. Your previous saved vault is untouched.';
  if (options.signal?.aborted) {
    promise.catch(() => {});
    throw new Error(abortMessage);
  }

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      options.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      promise.catch(() => {});
      reject(new Error(abortMessage));
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        promise.catch(() => {});
        reject(
          new Error(
            options.timeoutMessage ??
              'Cloud database timed out. Check your connection or try again later (free-tier daily quota resets tomorrow).'
          )
        );
      }, options.timeoutMs);
    }

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

export async function retryTransient<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 350;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new Error(
        'Cloud Vault operation was cancelled. Your previous saved vault is untouched.'
      );
    }
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !isTransientNetworkError(err)) {
        throw err;
      }
      const jitter = Math.round(Math.random() * 140);
      const delay = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
      await sleepWithAbort(delay, options.signal);
    }
  }
  throw lastError;
}

/**
 * Runs an async worker across `count` indices [0..count-1] using a sliding window
 * of up to `concurrency` active tasks. Stops launching new work immediately on first error
 * or AbortSignal cancellation.
 */
export async function runConcurrentIndices(
  count: number,
  concurrency: number,
  worker: (index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (count <= 0) return;
  const maxWorkers = Math.max(1, Math.min(concurrency, count));
  let nextIndex = 0;
  let firstError: unknown = null;
  let hasError = false;

  const runner = async () => {
    while (!hasError) {
      if (signal?.aborted) {
        if (!hasError) {
          hasError = true;
          firstError = new Error(
            'Cloud Vault operation was cancelled. Your previous saved vault is untouched.'
          );
        }
        return;
      }
      const idx = nextIndex++;
      if (idx >= count) return;
      try {
        await worker(idx);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  };

  const lanes = Array.from({ length: maxWorkers }, () => runner());
  await Promise.all(lanes);

  if (hasError) {
    throw firstError;
  }
}

/**
 * Throttles React progress callbacks so high-frequency transfer loops never starve rendering.
 * Always flushes immediately on phase transitions or completion (percent >= 100).
 */
export function createProgressThrottler<T extends { phase: string; percent: number }>(
  emit?: (value: T) => void,
  minIntervalMs = 140,
  nowFn: () => number = () => Date.now()
): (value: T, force?: boolean) => void {
  if (!emit) return () => {};
  let lastEmitAt = -Infinity;
  let lastPhase = '';
  let lastPercent = -1;

  return (value: T, force = false) => {
    const now = nowFn();
    const phaseChanged = value.phase !== lastPhase;
    const isTerminal = value.percent >= 100;
    const intervalElapsed = now - lastEmitAt >= minIntervalMs;

    if (force || phaseChanged || isTerminal || (intervalElapsed && value.percent !== lastPercent)) {
      lastEmitAt = now;
      lastPhase = value.phase;
      lastPercent = value.percent;
      emit(value);
    } else if (intervalElapsed) {
      lastEmitAt = now;
      emit(value);
    }
  };
}

/**
 * Formats live transfer throughput and estimated time remaining once meaningful work is measured.
 */
export function formatTransferStats(
  bytesDone: number,
  totalBytes: number,
  elapsedMs: number
): string {
  if (elapsedMs < 600 || bytesDone <= 0) return '';
  const bytesPerSec = bytesDone / (elapsedMs / 1000);
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';

  const speedLabel =
    bytesPerSec >= 1024 * 1024
      ? `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
      : `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;

  const remainingBytes = Math.max(0, totalBytes - bytesDone);
  if (remainingBytes === 0) return speedLabel;

  const etaSec = Math.ceil(remainingBytes / bytesPerSec);
  if (etaSec < 60) {
    return `${speedLabel} · ~${etaSec}s left`;
  }
  const mins = Math.floor(etaSec / 60);
  const secs = etaSec % 60;
  return `${speedLabel} · ~${mins}m ${secs}s left`;
}

/**
 * Yields control briefly to the browser event loop so painting and user clicks stay responsive.
 */
export function yieldToMainThread(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      // Fallback timeout ensures background tabs (where rAF is paused) never stall!
      const timer = setTimeout(resolve, 16);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}
