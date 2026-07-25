/**
 * TMDB (The Movie Database) provider implementation.
 * Fetches show and episode data from TMDB API.
 *
 * TODO: Implement TMDB REST API client.
 * TODO: Handle TMDB's different ID scheme vs TVMaze.
 * TODO: Map TMDB JSON responses to shared Show/Episode models.
 */
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'

export class TMDBProvider implements IEpisodeProvider {
  readonly name = 'TMDB'

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    // TODO: GET https://api.themoviedb.org/3/search/tv?query={query}
    throw new Error('Not implemented')
  }

  async getShow(externalId: string): Promise<Show | null> {
    // TODO: GET https://api.themoviedb.org/3/tv/{externalId}
    throw new Error('Not implemented')
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    // TODO: GET https://api.themoviedb.org/3/tv/{showExternalId}/season/{season}/episode/{episode}
    // TODO: TMDB requires iterating seasons to get all episodes
    throw new Error('Not implemented')
  }

  async getSchedule(date: string): Promise<Episode[]> {
    // TODO: TMDB doesn't have a single schedule endpoint like TVMaze
    // TODO: May need to aggregate from tracked shows
    throw new Error('Not implemented')
  }

  async isAvailable(): Promise<boolean> {
    // TODO: Health check with API key validation
    throw new Error('Not implemented')
  }
}