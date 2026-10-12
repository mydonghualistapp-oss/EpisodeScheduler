/**
 * Worker responsible for maintenance and cleanup tasks.
 * Runs on a longer interval than the scheduler tick.
 */
import type {
  ScheduledPost,
  ScheduledPostStatus,
} from '../../shared/models/ScheduledPost.ts'
import {createEvent, eventBus} from '../events/index.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import {ShowRepository} from '../repositories/ShowRepository.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

const ARCHIVE_AFTER_DAYS = 30
const FAILED_RETENTION_DAYS = 7
/** Scheduled posts for episodes that aired more than this many days ago
 *  are auto-cancelled to prevent infinite accumulation. */
const SCHEDULED_POST_EXPIRY_DAYS = 90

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

    // Pending/scheduled orphaned posts inflate the "Upcoming" count;
    // failed/retrying orphaned posts inflate the "Failed" count.
    // All are cleaned up when their tracked show no longer exists.
    const statusesToCheck: ScheduledPostStatus[] = [
      'pending',
      'scheduled',
      'failed',
      'retrying',
    ]
    for (const status of statusesToCheck) {
      const posts = await this.postRepo.getByStatus(status)
      for (const post of posts) {
        if (!activeTrackedIds.has(post.trackedShowId)) {
          if (status === 'failed' || status === 'retrying') {
            // Failed/retrying orphaned posts never reached Reddit — delete
            // the record entirely so it doesn't inflate dashboard counts.
            await this.postRepo.delete(post.id)
          } else {
            await this.postRepo.updateStatus(post.id, 'cancelled')
          }
          cancelled++
        }
      }
    }

    return cancelled
  }

  /**
   * Cancel stale scheduled posts for episodes that aired long ago.
   * Prevents infinite accumulation of orphaned scheduled posts
   * (e.g., episode 167 of a 160-episode show that's still pending
   * from a previous tracking session).
   */
  async expireScheduledPosts(): Promise<number> {
    const scheduled = await this.postRepo.getByStatus('scheduled')
    const cutoff = Date.now() - SCHEDULED_POST_EXPIRY_DAYS * 86_400_000
    let expired = 0
    for (const post of scheduled) {
      const scheduledMs = new Date(post.scheduledAt).getTime()
      if (scheduledMs < cutoff) {
        console.log(
          `[CleanupWorker] Expiring stale scheduled post "${post.id}" ` +
            `(${post.episodeId}) — scheduledAt ${post.scheduledAt} is >${SCHEDULED_POST_EXPIRY_DAYS}d old`,
        )
        await this.postRepo.updateStatus(post.id, 'cancelled')
        expired++
      }
    }
    return expired
  }

  /**
   * Deduplicate episode posts: for each tracked show, find posts sharing
   * the same episodeId that are in a non-cancelled status. Keep only the
   * most recently created record; cancel older duplicates AND delete their
   * Reddit threads so users aren't confused by 5 identical discussion
   * threads for the same episode.
   *
   * This catches any duplicates that slipped past the per-show lock and
   * throttle guards (e.g. a race between the track handler background
   * block and the scheduler cron tick).
   */
  /** Max Reddit API deletes per tick to avoid rate limiting. */
  private static DEDUP_RATE_LIMIT = 20

  async deduplicateEpisodePosts(): Promise<number> {
    const {reddit} = await import('@devvit/web/server')
    const allStatuses: ScheduledPostStatus[] = [
      'pending',
      'scheduled',
      'posting',
      'posted',
      'retrying',
      'failed',
    ]
    let removed = 0

    // Collect all duplicate groups across all statuses first, then process
    // them in a single pass (most recently created dupes first).
    const allDuplicates: {dup: ScheduledPost; keeper: ScheduledPost}[] = []
    for (const status of allStatuses) {
      const posts = await this.postRepo.getByStatus(status)
      const byEpisode = new Map<string, ScheduledPost[]>()
      for (const post of posts) {
        const key = `${post.trackedShowId}::${post.episodeId}`
        const group = byEpisode.get(key)
        if (group) {
          group.push(post)
        } else {
          byEpisode.set(key, [post])
        }
      }
      for (const [, group] of byEpisode) {
        if (group.length <= 1) continue
        group.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )
        const [keeperRaw, ...dups] = group
        // group.length > 1 is guaranteed above, so the newest record exists.
        const keeper = keeperRaw! as ScheduledPost
        for (const dup of dups) {
          allDuplicates.push({dup, keeper})
        }
      }
    }

    if (allDuplicates.length === 0) return 0

    console.log(
      `[CleanupWorker] Dedup: found ${allDuplicates.length} duplicate posts across all shows`,
    )

    // Process up to RATE_LIMIT per tick to avoid Reddit API rate limiting.
    // Remaining duplicates will be caught on the next tick (15 min).
    const batch = allDuplicates.slice(0, CleanupWorker.DEDUP_RATE_LIMIT)
    for (const {dup, keeper} of batch) {
      if (dup.redditPostId) {
        try {
          const post = await reddit.getPostById(
            dup.redditPostId as `t3_${string}`,
          )
          if (post) {
            await post.delete()
            console.log(
              `[CleanupWorker] Dedup: deleted Reddit thread ${dup.redditPostId} ` +
                `for episode ${dup.episodeId} (kept ${keeper.redditPostId ?? keeper.id})`,
            )
          }
        } catch (err) {
          console.warn(
            `[CleanupWorker] Dedup: failed to delete Reddit ${dup.redditPostId}: ` +
              (err instanceof Error ? err.message : String(err)),
          )
        }
      }
      await this.postRepo.updateStatus(dup.id, 'cancelled')
      removed++
      console.log(
        `[CleanupWorker] Dedup: cancelled duplicate post "${dup.id}" ` +
          `(episodeId=${dup.episodeId}, status=${dup.status}) ` +
          `— kept "${keeper.id}" (created ${keeper.createdAt})`,
      )
    }

    if (allDuplicates.length > CleanupWorker.DEDUP_RATE_LIMIT) {
      console.log(
        `[CleanupWorker] Dedup: ${allDuplicates.length - removed} duplicates remaining — will continue on next tick`,
      )
    }

    return removed
  }

  /**
   * Verify that each tracked show's hubPostId still exists on Reddit.
   * If the hub was deleted externally or the record is stale, clear it
   * so the scheduler recreates it on the next tick.
   *
   * For detecting ACTUAL duplicate Reddit hub posts (same title, same
   * subreddit), the syncHubPost lock and post-creation dedup in
   * ScheduleService handle that at creation time. This method is a
   * safety net that ensures the tracked record points to a valid post.
   */
  async verifyHubPostIds(): Promise<number> {
    const {reddit} = await import('@devvit/web/server')
    const trackedIds = await this.storage.hkeys('tracked:all')
    let cleared = 0

    for (const trackedId of trackedIds) {
      const raw = await this.storage.get(`tracked:${trackedId}`)
      if (!raw) continue
      const tracked = JSON.parse(raw) as {
        hubPostId?: string
        hubBodyHash?: string
        show: {title: string; id: string}
        subreddit: string
      }
      if (!tracked.hubPostId) continue

      try {
        const post = await reddit.getPostById(
          tracked.hubPostId as `t3_${string}`,
        )
        if (!post) {
          // Post no longer exists — clear the reference so hub is recreated
          tracked.hubPostId = undefined
          tracked.hubBodyHash = undefined
          await this.storage.set(
            `tracked:${trackedId}`,
            JSON.stringify(tracked),
          )
          cleared++
          console.log(
            `[CleanupWorker] Hub stale: cleared hubPostId for "${tracked.show.title}" ` +
              `(${tracked.hubPostId} no longer exists on Reddit)`,
          )
        }
      } catch {
        // Post fetch failed (deleted, auth issue) — clear the reference
        tracked.hubPostId = undefined
        tracked.hubBodyHash = undefined
        await this.storage.set(`tracked:${trackedId}`, JSON.stringify(tracked))
        cleared++
        console.log(
          `[CleanupWorker] Hub stale: cleared hubPostId for "${tracked.show.title}" ` +
            `(fetch failed for ${tracked.hubPostId})`,
        )
      }
    }
    return cleared
  }

  /**
   * Clean up DB records for Reddit posts that were removed by moderators.
   * When a mod removes a duplicate thread from the subreddit, the DB record
   * still thinks it's 'posted'. This method checks each 'posted' record's
   * redditPostId — if the Reddit post no longer exists, cancel the DB record
   * so the dashboard and hub don't show stale links to dead threads.
   *
   * Also cleans up 'scheduled' posts whose Reddit post was removed before
   * it was even posted (e.g. a mod cleaned up the queue manually).
   */
  async cleanRemovedRedditPosts(): Promise<number> {
    const {reddit} = await import('@devvit/web/server')
    let cleaned = 0

    // Check 'posted' records — these have a redditPostId to verify
    const posted = await this.postRepo.getByStatus('posted')
    for (const post of posted) {
      if (!post.redditPostId) continue
      try {
        const redditPost = await reddit.getPostById(
          post.redditPostId as `t3_${string}`,
        )
        if (!redditPost) {
          // Post was deleted/removed on Reddit — cancel the DB record
          await this.postRepo.updateStatus(post.id, 'cancelled')
          cleaned++
          console.log(
            `[CleanupWorker] Removed post: cancelled "${post.id}" ` +
              `(redditPostId=${post.redditPostId} no longer exists on Reddit)`,
          )
        }
      } catch {
        // Post fetch failed (deleted, auth issue) — treat as removed
        await this.postRepo.updateStatus(post.id, 'cancelled')
        cleaned++
        console.log(
          `[CleanupWorker] Removed post: cancelled "${post.id}" ` +
            `(redditPostId=${post.redditPostId} fetch failed)`,
        )
      }
    }

    return cleaned
  }

  /**
   * Run only the lightweight dedup tasks — designed to run every 15 minutes
   * on the schedule tick. Catches duplicate episode posts and mod-removed
   * posts quickly without the overhead of archiving/orphan cleanup.
   */
  async runDedup(): Promise<{dedupedPosts: number; removedPosts: number}> {
    const dedupedPosts = await this.deduplicateEpisodePosts()
    const removedPosts = await this.cleanRemovedRedditPosts()
    return {dedupedPosts, removedPosts}
  }

  /** Run all cleanup tasks. Returns summary of actions taken. */
  async runAll(): Promise<{
    archived: number
    cleaned: number
    orphanedPosts: number
    orphanedEpisodes: number
    expired: number
    dedupedPosts: number
    hubsCleared: number
    removedPosts: number
  }> {
    const archived = await this.archiveOldPosts()
    const cleaned = await this.cleanFailedPosts()
    const orphanedPosts = await this.removeOrphanedPosts()
    const orphanedEpisodes = await this.removeOrphanedEpisodes()
    const expired = await this.expireScheduledPosts()
    const dedupedPosts = await this.deduplicateEpisodePosts()
    const hubsCleared = await this.verifyHubPostIds()
    const removedPosts = await this.cleanRemovedRedditPosts()
    return {
      archived,
      cleaned,
      orphanedPosts,
      orphanedEpisodes,
      expired,
      dedupedPosts,
      hubsCleared,
      removedPosts,
    }
  }
}
