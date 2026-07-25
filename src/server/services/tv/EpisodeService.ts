/**
 * Service responsible for managing episode data.
 * Handles episode lookups, matching against tracked shows,
 * and determining which episodes need discussion threads.
 *
 * TODO: Implement episode lookup and filtering logic.
 * TODO: Implement duplicate detection for already-scheduled episodes.
 * TODO: Integrate with StorageService for persistence.
 */
export class EpisodeService {
  /** Get all upcoming episodes for a tracked show within a date range. */
  async getUpcomingEpisodes(trackedShowId: string, fromDate: Date, toDate: Date): Promise<void> {
    // TODO: Query episodes by date range
    // TODO: Filter against already-scheduled posts
    throw new Error('Not implemented')
  }

  /** Mark episodes as processed for a tracked show. */
  async markProcessed(episodeId: string, trackedShowId: string): Promise<void> {
    // TODO: Update lastProcessedSeason/Episode on TrackedShow
    // TODO: Create ScheduledPost record
    throw new Error('Not implemented')
  }

  /** Refresh episode data for a specific show from the external API. */
  async refreshEpisodesForShow(externalId: string): Promise<void> {
    // TODO: Fetch latest episodes from TV API
    // TODO: Upsert into local storage
    // TODO: Handle new seasons
    throw new Error('Not implemented')
  }

  /** Find the next unprocessed episode for a tracked show. */
  async findNextUnprocessed(trackedShowId: string): Promise<void> {
    // TODO: Compare tracked show's lastProcessedEpisode with available episodes
    // TODO: Return the next episode that needs a post
    throw new Error('Not implemented')
  }
}