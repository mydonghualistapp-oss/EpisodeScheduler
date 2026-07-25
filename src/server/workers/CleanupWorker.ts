/**
 * Worker responsible for maintenance and cleanup tasks.
 * Runs on a longer interval than the scheduler tick.
 *
 * TODO: Implement old post archiving (posted -> archived).
 * TODO: Implement failed post cleanup and notification.
 * TODO: Implement orphaned data detection.
 */
export class CleanupWorker {
  /** Archive old posted threads beyond the retention period. */
  async archiveOldPosts(): Promise<void> {
    // TODO: Query PostRepository for old posted records
    // TODO: Transition to archived status
    throw new Error('Not implemented')
  }

  /** Clean up failed post records beyond retry limit. */
  async cleanFailedPosts(): Promise<void> {
    // TODO: Find posts stuck in retrying with exhausted retries
    // TODO: Mark as failed
    // TODO: Optionally notify admins
    throw new Error('Not implemented')
  }

  /** Remove orphaned episodes for shows that are no longer tracked. */
  async removeOrphanedEpisodes(): Promise<void> {
    // TODO: Find episodes whose show no longer has any active tracked records
    // TODO: Delete or archive them
    throw new Error('Not implemented')
  }
}