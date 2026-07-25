/**
 * Search service — the only service that knows about providers.
 * The rest of the app calls this to search for shows.
 * The rest of the app never touches ProviderRegistry or TVMaze directly.
 */
import type {Show} from '../../shared/models/Show.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {TVMazeProvider} from '../providers/tvmaze/TVMazeProvider.ts'

export class SearchService {
  constructor() {
    // Register TVMaze on first use if not already registered
    if (!providerRegistry.getProvider('TVMaze')) {
      providerRegistry.register(new TVMazeProvider())
    }
  }

  /** Search for shows by query string. Returns deduplicated results. */
  async searchShows(query: string): Promise<Show[]> {
    const results = await providerRegistry.searchAll(query)
    return results.map((r) => r.show)
  }
}