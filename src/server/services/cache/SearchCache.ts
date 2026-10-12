/**
 * In-memory TTL cache for search results.
 *
 * Prevents repeated identical searches from hitting SIMKL/TVMaze.
 * Every search keystroke previously generated API calls — now identical
 * queries within the TTL window return cached results with zero provider
 * requests.
 *
 * Key normalization: "Dark Matter", " dark matter ", "DARK MATTER" all
 * map to the same cache entry.
 *
 * Scoped to a single process — Devvit apps are single-process, so
 * cross-process cache coherence isn't needed.
 */

interface SearchCacheEntry<T> {
  value: T
  expiresAt: number
}

/** Default TTL for search results — short enough to show fresh results
 *  when a new show starts airing, long enough to deduplicate rapid typing. */
const DEFAULT_SEARCH_TTL_MS = 3 * 60 * 1000 // 3 minutes

/** Normalize a search query for consistent cache key generation.
 *  Strips punctuation, collapses whitespace, lowercases. */
function normalizeQuery(query: string): string {
  return query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '') // preserve letters, numbers, whitespace across all scripts
    .replace(/\s+/g, ' ')
    .trim()
}

export class SearchCache {
  private cache = new Map<string, SearchCacheEntry<unknown>>()
  /** In-flight locks per cache key. If two callers request the same key
   *  simultaneously, the second waits for the first's result instead of
   *  making a duplicate provider call. */
  private inflight = new Map<string, Promise<unknown>>()
  private defaultTtlMs: number

  constructor(defaultTtlMs = DEFAULT_SEARCH_TTL_MS) {
    this.defaultTtlMs = defaultTtlMs
  }

  /**
   * Get cached search results, or compute and cache them if missing/expired.
   * The query is normalized before key lookup so variant spellings map to
   * the same entry.
   *
   * Concurrent identical requests are deduplicated: the second caller waits
   * for the first's in-flight result instead of making a duplicate provider
   * call.
   */
  async getOrCompute<T>(
    provider: string,
    query: string,
    compute: () => Promise<T>,
    ttlMs?: number,
  ): Promise<T> {
    const key = this.makeKey(provider, query)

    // Tier 1: Cache hit — return immediately
    const entry = this.cache.get(key) as SearchCacheEntry<T> | undefined
    if (entry && entry.expiresAt > Date.now()) {
      console.log(
        `[SearchCache] Cache hit for "${key}" — serving cached results`,
      )
      return entry.value
    }

    // Tier 2: In-flight dedup — another caller is already computing this key
    const existing = this.inflight.get(key)
    if (existing) {
      console.log(
        `[SearchCache] Concurrent request for "${key}" — reusing in-flight lookup`,
      )
      return existing as Promise<T>
    }

    // Tier 3: Compute, cache, and clean up in-flight lock
    console.log(
      `[SearchCache] Cache miss for "${key}" — fetching from providers`,
    )
    const promise = compute()
      .then(value => {
        this.cache.set(key, {
          value,
          expiresAt: Date.now() + (ttlMs ?? this.defaultTtlMs),
        })
        this.inflight.delete(key)
        return value
      })
      .catch(err => {
        // On failure, remove the in-flight lock so the next caller can retry
        this.inflight.delete(key)
        throw err
      })
    this.inflight.set(key, promise)
    return promise
  }

  /** Build a normalized cache key from provider name + query. */
  private makeKey(provider: string, query: string): string {
    return `${provider}:${normalizeQuery(query)}`
  }

  /** Invalidate all cached results for a specific provider. */
  invalidateProvider(provider: string): void {
    const prefix = `${provider}:`
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key)
    }
  }

  /** Clear the entire search cache. */
  clear(): void {
    this.cache.clear()
  }

  /** Number of entries (including expired). */
  get size(): number {
    return this.cache.size
  }
}

/** Exported for testing — the normalize function. */
export {normalizeQuery}
