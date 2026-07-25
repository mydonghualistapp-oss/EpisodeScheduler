/**
 * AniList provider implementation.
 * Fetches anime and episode data from the AniList GraphQL API.
 *
 * TODO: Implement AniList GraphQL client.
 * TODO: Handle anime-specific fields (episode count, season, etc.).
 * TODO: Map AniList responses to shared Show/Episode models.
 */
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'

export class AniListProvider implements IEpisodeProvider {
  readonly name = 'AniList'

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    // TODO: POST to https://graphql.anilist.co with search query
    // TODO: Parse GraphQL response
    throw new Error('Not implemented')
  }

  async getShow(externalId: string): Promise<Show | null> {
    // TODO: Fetch single anime by AniList ID
    throw new Error('Not implemented')
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    // TODO: Fetch episodes via airing schedule GraphQL query
    throw new Error('Not implemented')
  }

  async getSchedule(date: string): Promise<Episode[]> {
    // TODO: Query airing schedule for a specific date
    throw new Error('Not implemented')
  }

  async isAvailable(): Promise<boolean> {
    // TODO: Simple ping query to AniList API
    throw new Error('Not implemented')
  }
}