/**
 * Repository for ScheduledPost data persistence.
 *
 * TODO: Implement state machine transition methods.
 * TODO: Implement queries by status for the scheduler worker.
 * TODO: Implement due-posts query for execution.
 */
export class PostRepository {
  /** Save a new scheduled post record. */
  async save(post: unknown): Promise<void> {
    // TODO: Persist scheduled post
    throw new Error('Not implemented')
  }

  /** Get a scheduled post by ID. */
  async getById(id: string): Promise<void> {
    // TODO: Fetch single scheduled post
    throw new Error('Not implemented')
  }

  /** Get all posts due for execution (scheduled status with scheduledAt <= now). */
  async getDuePosts(): Promise<void> {
    // TODO: Query posts with status = 'scheduled' and scheduledAt <= now
    throw new Error('Not implemented')
  }

  /** Get posts by tracked show. */
  async getByTrackedShowId(trackedShowId: string): Promise<void> {
    // TODO: Fetch all posts for a tracked show
    throw new Error('Not implemented')
  }

  /** Update the status of a post (state machine transition). */
  async updateStatus(id: string, newStatus: string): Promise<void> {
    // TODO: Validate state transition before persisting
    // TODO: Update status and updatedAt timestamp
    throw new Error('Not implemented')
  }

  /** Get posts that are in retrying status and ready for retry. */
  async getRetryablePosts(): Promise<void> {
    // TODO: Query posts with status = 'retrying' and retryCount < maxRetries
    throw new Error('Not implemented')
  }

  /** Mark old posted records as archived. */
  async archiveOldPosts(beforeDate: string): Promise<void> {
    // TODO: Bulk update posted -> archived for records older than beforeDate
    throw new Error('Not implemented')
  }

  /** Delete a scheduled post record. */
  async delete(id: string): Promise<void> {
    // TODO: Remove scheduled post by ID
    throw new Error('Not implemented')
  }
}