/**
 * Registry of all registered episode data providers.
 * The scheduler uses this registry to query all available sources
 * without caring which provider(s) are active.
 */
import type {IEpisodeProvider, ProviderSearchResult} from './types.ts'

export class ProviderRegistry {
  private providers: Map<string, IEpisodeProvider> = new Map()

  /** Register a new data provider. */
  register(provider: IEpisodeProvider): void {
    this.providers.set(provider.name, provider)
  }

  /** Unregister a provider by name. */
  unregister(name: string): void {
    this.providers.delete(name)
  }

  /** Get a specific provider by name. */
  getProvider(name: string): IEpisodeProvider | undefined {
    return this.providers.get(name)
  }

  /** Get all registered providers. */
  getAllProviders(): IEpisodeProvider[] {
    return [...this.providers.values()]
  }

  /**
   * Search across all registered providers, returning merged results.
   * Results are deduplicated by normalized title and sorted by confidence.
   * Returns provider status info so the UI can show partial failures.
   */ async searchAll(query: string): Promise<{
    results: ProviderSearchResult[]
    providerStatus: {total: number; succeeded: number; failed: number}
  }> {
    const allResults: ProviderSearchResult[] = []
    const seenTitles = new Set<string>()

    const providers = this.getAllProviders()
    const total = providers.length

    // Run all provider searches in parallel for faster results.
    const outcomes = await Promise.allSettled(
      providers.map(p => p.searchShows(query)),
    )

    let succeeded = 0
    let failed = 0

    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled') {
        succeeded++
        for (const result of outcome.value) {
          // Exclude concluded shows — no value in tracking shows that won't air new episodes
          const status = result.show.status?.toLowerCase()
          if (
            status === 'ended' ||
            status === 'canceled/ended' ||
            status === 'finished'
          )
            continue

          const normalized = result.show.title.toLowerCase().trim()
          if (!seenTitles.has(normalized)) {
            seenTitles.add(normalized)
            allResults.push(result)
          }
        }
      } else {
        failed++
        console.error(`Provider search failed:`, outcome.reason)
      }
    }

    // Sort by confidence descending
    allResults.sort((a, b) => b.confidence - a.confidence)
    return {results: allResults, providerStatus: {total, succeeded, failed}}
  }

  /**
   * Search with a primary/fallback pattern.
   * The primary provider runs first. If it returns zero results, the
   * fallback runs. Errors from the primary still count toward providerStatus
   * so the UI can surface "some sources unavailable" — they're not silently
   * masked by a successful fallback.
   *
   * @param primaryName   Name of the primary provider (must be registered)
   * @param fallbackName  Name of the fallback provider (optional — skipped if
   *                      not registered or empty string)
   * @param query         Search query string
   */
  async searchWithFallback(
    primaryName: string,
    fallbackName: string,
    query: string,
  ): Promise<{
    results: ProviderSearchResult[]
    providerStatus: {total: number; succeeded: number; failed: number}
  }> {
    const primary = this.getProvider(primaryName)
    const fallback = this.getProvider(fallbackName)

    let succeeded = 0
    let failed = 0
    const total = fallback ? 2 : 1
    let results: ProviderSearchResult[] = []

    if (!primary) {
      // Primary provider not registered — silently return empty.
      // The caller (SearchService) will see 0 results and won't attempt
      // the fallback either (no results to trigger "zero results, try
      // fallback" logic). The providerStatus reflects the missed source.
      console.warn(
        `searchWithFallback: primary provider "${primaryName}" is not registered — skipping`,
      )
      return {results: [], providerStatus: {total, succeeded, failed}}
    }

    try {
      results = await primary.searchShows(query)
      succeeded++
    } catch (err) {
      failed++
      console.error(`Provider ${primary.name} search failed:`, err)
    }

    if (results.length === 0 && fallback) {
      try {
        results = await fallback.searchShows(query)
        succeeded++
      } catch (err) {
        failed++
        console.error(`Provider ${fallback.name} search failed:`, err)
      }
    }

    return {results, providerStatus: {total, succeeded, failed}}
  }

  /** Get the first available provider. */
  async getPrimaryProvider(): Promise<IEpisodeProvider | null> {
    for (const provider of this.providers.values()) {
      try {
        if (await provider.isAvailable()) {
          return provider
        }
      } catch (err) {
        console.warn(
          `[ProviderRegistry] ${provider.name} availability check failed:`,
          err,
        )
      }
    }
    return null
  }
}

/** Singleton provider registry — providers registered here are available app-wide. */
export const providerRegistry = new ProviderRegistry()
