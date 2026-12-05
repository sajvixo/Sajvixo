export interface HydrationBudget {
  maxEntries: number;
  maxBytes: number;
  isLowMemory: boolean;
}

export interface HydratedCacheEntry {
  id: string;
  bytes: number;
  hasOriginal: boolean;
  blobUrl?: string;
}

/**
 * Detects constrained mobile / low-RAM devices so the in-memory binary cache
 * stays well below browser OOM thresholds when gigabytes are stored offline.
 */
export function getHydrationBudget(env?: {
  deviceMemory?: number;
  hardwareConcurrency?: number;
  isMobileViewport?: boolean;
  userAgent?: string;
}): HydrationBudget {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const deviceMemory = env?.deviceMemory ?? nav?.deviceMemory;
  const cores = env?.hardwareConcurrency ?? nav?.hardwareConcurrency;
  const ua = env?.userAgent ?? nav?.userAgent ?? '';
  const isMobileUa = /android|iphone|ipad|ipod|mobile/i.test(ua);
  const isMobileViewport =
    env?.isMobileViewport ??
    (typeof window !== 'undefined' ? window.innerWidth < 768 : false);

  const isLowMemory =
    (typeof deviceMemory === 'number' && deviceMemory <= 4) ||
    (typeof cores === 'number' && cores <= 4 && (isMobileUa || isMobileViewport)) ||
    isMobileUa ||
    isMobileViewport;

  if (isLowMemory) {
    return {
      maxEntries: 6,
      maxBytes: 48 * 1024 * 1024, // 48 MB active payload cap on mobile / low-RAM
      isLowMemory: true,
    };
  }

  return {
    maxEntries: 14,
    maxBytes: 128 * 1024 * 1024, // 128 MB active payload cap on desktop
    isLowMemory: false,
  };
}

/**
 * Deterministic LRU cache that tracks hydrated file payload sizes in RAM and
 * returns unpinned least-recently-used entries to evict (dehydrate) when the
 * entry or byte budget is exceeded.
 */
export class HydrationLruCache {
  private readonly entries = new Map<string, HydratedCacheEntry>();
  private readonly pinGroups = new Map<string, Set<string>>();
  private totalBytes = 0;
  private maxEntries: number;
  private maxBytes: number;

  constructor(budget: Pick<HydrationBudget, 'maxEntries' | 'maxBytes'>) {
    this.maxEntries = Math.max(1, budget.maxEntries);
    this.maxBytes = Math.max(1024 * 1024, budget.maxBytes);
  }

  public updateBudget(budget: Pick<HydrationBudget, 'maxEntries' | 'maxBytes'>): HydratedCacheEntry[] {
    this.maxEntries = Math.max(1, budget.maxEntries);
    this.maxBytes = Math.max(1024 * 1024, budget.maxBytes);
    return this.evictIfNeeded();
  }

  public has(id: string): boolean {
    return this.entries.has(id);
  }

  public get(id: string): HydratedCacheEntry | undefined {
    const existing = this.entries.get(id);
    if (!existing) return undefined;
    // Move to most-recently-used tail
    this.entries.delete(id);
    this.entries.set(id, existing);
    return existing;
  }

  public touch(id: string): void {
    this.get(id);
  }

  public setPinned(group: string, ids: Iterable<string>): void {
    const next = new Set<string>();
    for (const id of ids) {
      if (id) next.add(id);
    }
    if (next.size === 0) {
      this.pinGroups.delete(group);
    } else {
      this.pinGroups.set(group, next);
    }
  }

  public isPinned(id: string): boolean {
    for (const group of this.pinGroups.values()) {
      if (group.has(id)) return true;
    }
    return false;
  }

  /**
   * Inserts or updates a hydrated entry and returns any unpinned LRU entries
   * evicted to stay within `maxEntries` and `maxBytes`.
   */
  public put(entry: HydratedCacheEntry): HydratedCacheEntry[] {
    const prev = this.entries.get(entry.id);
    if (prev) {
      this.totalBytes -= prev.bytes;
      this.entries.delete(entry.id);
    }
    const normalized: HydratedCacheEntry = {
      id: entry.id,
      bytes: Math.max(0, entry.bytes),
      hasOriginal: entry.hasOriginal,
      blobUrl: entry.blobUrl,
    };
    this.entries.set(entry.id, normalized);
    this.totalBytes += normalized.bytes;
    return this.evictIfNeeded(entry.id);
  }

  public delete(id: string): HydratedCacheEntry | undefined {
    const prev = this.entries.get(id);
    if (!prev) return undefined;
    this.entries.delete(id);
    this.totalBytes -= prev.bytes;
    return prev;
  }

  public clear(): HydratedCacheEntry[] {
    const all = Array.from(this.entries.values());
    this.entries.clear();
    this.totalBytes = 0;
    return all;
  }

  public evictIfNeeded(protectId?: string): HydratedCacheEntry[] {
    const evicted: HydratedCacheEntry[] = [];
    if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxBytes) {
      return evicted;
    }

    for (const [id, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxBytes) {
        break;
      }
      if (id === protectId || this.isPinned(id)) {
        continue;
      }
      this.entries.delete(id);
      this.totalBytes -= entry.bytes;
      evicted.push(entry);
    }
    return evicted;
  }

  public getStats(): { count: number; totalBytes: number; maxEntries: number; maxBytes: number } {
    return {
      count: this.entries.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }
}
