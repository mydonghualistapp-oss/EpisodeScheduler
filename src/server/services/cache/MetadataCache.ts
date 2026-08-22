/**
 * In-memory TTL cache for show metadata.
 *
 * Multiple services (ScheduleService, SyncWorker, EpisodeWorker) may call
 * `ensureShowSummary()` for the same show within a single scheduler tick.
 * Without caching, each call hits the provider API independently.
 *
 * This cache eliminates redundant calls with a configurable TTL (default 5 min).
 * It's scoped to a single process — Devvit apps are single-process, so
 * cross-process cache coherence isn't needed.
 */

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

export class MetadataCache {
  private cache = new Map<string, CacheEntry<unknown>>()
  private defaultTtlMs: number

  constructor(defaultTtlMs = 5 * 60 * 1000) {
    this.defaultTtlMs = defaultTtlMs
  }

  /** Get a cached value, or compute and cache it if missing/expired. */
  async getOrCompute<T>(
    key: string,
    compute: () => Promise<T>,
    ttlMs?: number,
  ): Promise<T> {
    const entry = this.cache.get(key) as CacheEntry<T> | undefined
    if (entry && entry.expiresAt > Date.now()) {
      return entry.value
    }

    const value = await compute()
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + (ttlMs ?? this.defaultTtlMs),
    })
    return value
  }

  /** Manually set a cache entry. */
  set<T>(key: string, value: T, ttlMs?: number): void {
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + (ttlMs ?? this.defaultTtlMs),
    })
  }

  /** Get a cached value (returns undefined if missing/expired). */
  get<T>(key: string): T | undefined {
    const entry = this.cache.get(key) as CacheEntry<T> | undefined
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.cache.delete(key)
      return undefined
    }
    return entry.value
  }

  /** Check if a key exists and is not expired. */
  has(key: string): boolean {
    return this.get(key) !== undefined
  }

  /** Invalidate a specific key. */
  invalidate(key: string): void {
    this.cache.delete(key)
  }

  /** Invalidate all keys matching a prefix. */
  invalidatePrefix(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key)
    }
  }

  /** Clear the entire cache. */
  clear(): void {
    this.cache.clear()
  }

  /** Number of entries in the cache (including expired ones). */
  get size(): number {
    return this.cache.size
  }
}

/** Singleton metadata cache — shared across all services. */
export const metadataCache = new MetadataCache()
