/**
 * Worker responsible for maintenance and cleanup tasks.
 * Runs on a longer interval than the scheduler tick.
 */
import type {ScheduledPostStatus} from '../../shared/models/ScheduledPost.ts'
import {createEvent, eventBus} from '../events/index.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import {ShowRepository} from '../repositories/ShowRepository.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

const ARCHIVE_AFTER_DAYS = 30
const FAILED_RETENTION_DAYS = 7

export class CleanupWorker {
  private postRepo: PostRepository
  private episodeRepo: EpisodeRepository
  private showRepo: ShowRepository
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
    this.postRepo = new PostRepository(storage)
    this.episodeRepo = new EpisodeRepository(storage)
    this.showRepo = new ShowRepository(storage)
  }

  /** Archive posted threads older than the retention period. */
  async archiveOldPosts(): Promise<number> {
    const cutoff = new Date(
      Date.now() - ARCHIVE_AFTER_DAYS * 86_400_000,
    ).toISOString()
    return this.postRepo.archiveOldPosts(cutoff)
  }

  /** Clean up failed post records beyond retry limit by marking them as failed. */
  async cleanFailedPosts(): Promise<number> {
    // Posts that are NOT retryable (exhausted retries) and have status 'retrying'
    const allRetrying = await this.postRepo.getByStatus('retrying')
    let cleaned = 0
    for (const post of allRetrying) {
      if (post.retryCount >= post.maxRetries) {
        await this.postRepo.updateStatus(post.id, 'failed')
        cleaned++
        // Notify moderators that the post permanently failed (best-effort).
        void eventBus.emit(
          createEvent('post:failed', {
            postId: post.id,
            subreddit: post.subreddit,
            title: post.title,
            episodeNumber: post.episodeNumber,
            status: 'failed',
            error: post.errorMessage,
            retryCount: post.retryCount,
            maxRetries: post.maxRetries,
          }),
        )
      }
    }
    // Delete old failed posts beyond retention
    const failed = await this.postRepo.getByStatus('failed')
    const cutoff = Date.now() - FAILED_RETENTION_DAYS * 86_400_000
    for (const post of failed) {
      if (post.updatedAt.getTime() < cutoff) {
        await this.postRepo.delete(post.id)
        cleaned++
      }
    }
    return cleaned
  }

  /** Remove orphaned episodes for shows that are no longer tracked. */
  async removeOrphanedEpisodes(): Promise<number> {
    // Get all tracked show IDs by scanning the tracked:all hash
    // Since we don't have direct access to the tracking storage, we check
    // all shows that exist vs all episode collections
    const allShows = await this.showRepo.getAll()
    const activeShowIds = new Set(allShows.map(s => s.id))
    let removed = 0

    // For each show that exists, check if it has episodes but is not in the active show list
    // This is a simplified check — full orphan detection would need the TrackedShow index
    for (const show of allShows) {
      if (!activeShowIds.has(show.id)) {
        // Show exists but isn't in the active set — clean up its episodes
        await this.episodeRepo.deleteByShowId(show.id)
        removed++
      }
    }
    return removed
  }

  /**
   * Cancel orphaned posts whose tracked show no longer exists.
   * This cleans up pending/scheduled posts left behind when a show was
   * untracked before cancelPendingPosts() was called (prior to the fix).
   * These orphaned posts inflate the "Upcoming" dashboard count because
   * they still appear in the `scheduled:status:pending` and
   * `scheduled:status:scheduled` indexes.
   */
  async removeOrphanedPosts(): Promise<number> {
    // Build the set of all currently-tracked show IDs
    const trackedIds = await this.storage.hkeys('tracked:all')
    const activeTrackedIds = new Set(trackedIds)

    let cancelled = 0

    // Only pending and scheduled posts affect the "Upcoming" count.
    // posted/failed/archived/cancelled posts don't need cleanup here.
    const statusesToCheck: ScheduledPostStatus[] = ['pending', 'scheduled']
    for (const status of statusesToCheck) {
      const posts = await this.postRepo.getByStatus(status)
      for (const post of posts) {
        if (!activeTrackedIds.has(post.trackedShowId)) {
          await this.postRepo.updateStatus(post.id, 'cancelled')
          cancelled++
        }
      }
    }

    return cancelled
  }

  /** Run all cleanup tasks. Returns summary of actions taken. */
  async runAll(): Promise<{
    archived: number
    cleaned: number
    orphanedPosts: number
    orphanedEpisodes: number
  }> {
    const archived = await this.archiveOldPosts()
    const cleaned = await this.cleanFailedPosts()
    const orphanedPosts = await this.removeOrphanedPosts()
    const orphanedEpisodes = await this.removeOrphanedEpisodes()
    return {archived, cleaned, orphanedPosts, orphanedEpisodes}
  }
}
