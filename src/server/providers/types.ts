/**
 * Provider interfaces for a plugin-based data source architecture.
 * The scheduler never needs to know where episode data comes from.
 * It only consumes Episode[] and Show[].
 *
 * To add a new source (TMDB, MyAnimeList):
 *   1. Implement IEpisodeProvider
 *   2. Place it in providers/<name>/
 *   3. Register it in ProviderRegistry
 */

import type {Episode} from '../../shared/models/Episode.ts'
import type {Show} from '../../shared/models/Show.ts'

/** Result from a provider search operation. */
export interface ProviderSearchResult {
  show: Show
  confidence: number // 0-1 match confidence for fuzzy matching
}

/** Interface all episode data providers must implement. */
export interface IEpisodeProvider {
  /** Display name of the provider (e.g., "TVMaze", "TMDB"). */
  readonly name: string

  /** Search for shows by title. */
  searchShows(query: string): Promise<ProviderSearchResult[]>

  /** Get a show by its external ID within this provider's system. */
  getShow(externalId: string): Promise<Show | null>

  /** Get all episodes for a show. */
  getEpisodes(showExternalId: string): Promise<Episode[]>

  /** Get the schedule for a specific date. */
  getSchedule(date: string): Promise<Episode[]>

  /** Whether this provider is currently available/healthy. */
  isAvailable(): Promise<boolean>

  /**
   * Get artwork/image URL for a specific episode (optional).
   * Used for discussion thread artwork. Providers that don't support
   * episode-level artwork can omit this method.
   * @param episodeExternalId - The provider's external episode ID
   * @returns Image URL or undefined if no artwork available
   */
  getEpisodeArtwork?(episodeExternalId: string): Promise<string | undefined>
}
