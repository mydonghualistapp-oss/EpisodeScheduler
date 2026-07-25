/**
 * Worker responsible for discovering new episodes for tracked shows.
 * Runs periodically to query providers for upcoming episodes and
 * creates ScheduledPost records for new, unprocessed episodes.
 *
 * TODO: Implement episode discovery loop.
 * TODO: Handle season breaks and mid-season finales.
 * TODO: Respect per-show lastProcessed tracking.
 */
export class EpisodeWorker {
  /** Check all tracked shows for new episodes. */
  async discoverNewEpisodes(): Promise<void> {
    // TODO: Iterate active tracked shows
    // TODO: For each show, query provider for upcoming episodes
    // TODO: Compare with last processed episode
    // TODO: Create ScheduledPost records for new episodes
    throw new Error('Not implemented')
  }
}