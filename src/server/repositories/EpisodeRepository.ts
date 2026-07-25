/**
 * Repository for Episode data persistence.
 *
 * TODO: Implement CRUD operations via StorageService.
 * TODO: Implement date-range queries for scheduling.
 */
export class EpisodeRepository {
  /** Save a batch of episodes (upsert). */
  async saveMany(episodes: unknown[]): Promise<void> {
    // TODO: Batch upsert episodes
    throw new Error('Not implemented')
  }

  /** Get an episode by its ID. */
  async getById(id: string): Promise<void> {
    // TODO: Fetch single episode
    throw new Error('Not implemented')
  }

  /** Get all episodes for a show. */
  async getByShowId(showId: string): Promise<void> {
    // TODO: Fetch episodes ordered by season/episode number
    throw new Error('Not implemented')
  }

  /** Get episodes that air between two dates. */
  async getByAirDateRange(fromDate: string, toDate: string): Promise<void> {
    // TODO: Query episodes within date range
    throw new Error('Not implemented')
  }

  /** Delete episodes for a show (e.g., when refreshing). */
  async deleteByShowId(showId: string): Promise<void> {
    // TODO: Remove all episodes for a given show
    throw new Error('Not implemented')
  }
}