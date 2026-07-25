/**
 * Registry of all registered episode data providers.
 * The scheduler uses this registry to query all available sources
 * without caring which provider(s) are active.
 *
 * Usage:
 *   const registry = new ProviderRegistry()
 *   registry.register(new TVMazeProvider())
 *   const results = await registry.searchAll("Swallowed Star")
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
   */
  async searchAll(query: string): Promise<ProviderSearchResult[]> {
    const allResults: ProviderSearchResult[] = []
    const seenTitles = new Set<string>()

    const providers = this.getAllProviders()
    for (const provider of providers) {
      try {
        const available = await provider.isAvailable()
        if (!available) continue

        const results = await provider.searchShows(query)
        for (const result of results) {
          const normalized = result.show.title.toLowerCase().trim()
          if (!seenTitles.has(normalized)) {
            seenTitles.add(normalized)
            allResults.push(result)
          }
        }
      } catch (err) {
        console.error(`Provider ${provider.name} search failed:`, err)
      }
    }

    // Sort by confidence descending
    allResults.sort((a, b) => b.confidence - a.confidence)
    return allResults
  }

  /** Get the first available provider. */
  async getPrimaryProvider(): Promise<IEpisodeProvider | null> {
    for (const provider of this.providers.values()) {
      try {
        if (await provider.isAvailable()) {
          return provider
        }
      } catch {
        continue
      }
    }
    return null
  }
}

/** Singleton provider registry with TVMaze pre-registered. */
export const providerRegistry = new ProviderRegistry()