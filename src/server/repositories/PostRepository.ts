/**
 * Repository for ScheduledPost data persistence.
 *
 * Storage pattern:
 *   scheduled:{id} — JSON string of ScheduledPost
 *   scheduled:status:{status} — Hash of {postId -> '1'}
 */
import type {
  ScheduledPost,
  ScheduledPostStatus,
} from '../../shared/models/ScheduledPost.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

/**
 * Map `episodeId` → the MOST RECENTLY CREATED ScheduledPost.
 *
 * Older versions of the duplicate guard in EpisodeWorker could create several
 * records for the same episode (a post is only blocked while pending/scheduled,
 * so once one went "posted" the next tick created a fresh one). Consumers that
 * need a single status per episode (dashboard grid, discussion hub) must use
 * the latest record, not whatever `find()` happens to return first.
 */
export function indexLatestPosts(
  posts: ScheduledPost[],
): Map<string, ScheduledPost> {
  const latest = new Map<string, ScheduledPost>()
  const sorted = [...posts].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )
  for (const post of sorted) {
    if (!latest.has(post.episodeId)) latest.set(post.episodeId, post)
  }
  return latest
}

export class PostRepository {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  /** Save a new scheduled post record. */
  async save(post: ScheduledPost): Promise<void> {
    await this.storage.set(`scheduled:${post.id}`, JSON.stringify(post))
    await this.storage.hset(`scheduled:status:${post.status}`, post.id, '1')
  }

  /** Get a scheduled post by ID. */
  async getById(id: string): Promise<ScheduledPost | null> {
    const raw = await this.storage.get(`scheduled:${id}`)
    if (!raw) return null
    return JSON.parse(raw) as ScheduledPost
  }

  /** Get all posts currently in a given status. */
  async getByStatus(status: ScheduledPostStatus): Promise<ScheduledPost[]> {
    const ids = await this.storage.hkeys(`scheduled:status:${status}`)
    if (ids.length === 0) return []
    const raw = await this.storage.mget(ids.map(id => `scheduled:${id}`))
    return raw
      .filter((r): r is string => r !== null)
      .map(r => JSON.parse(r) as ScheduledPost)
  }

  /** Get all posts due for execution (scheduled status with scheduledAt <= now).
   *  Sorted by scheduledAt then season/episode so posts within a show are
   *  created episode-by-episode — the "Previous Episode" link of a post can
   *  only resolve once its predecessor's redditPostId exists in storage. */
  async getDuePosts(): Promise<ScheduledPost[]> {
    const posts = await this.getByStatus('scheduled')
    const now = new Date()
    return posts
      .filter(p => new Date(p.scheduledAt) <= now)
      .sort((a, b) => {
        const ta = new Date(a.scheduledAt).getTime()
        const tb = new Date(b.scheduledAt).getTime()
        if (ta !== tb) return ta - tb
        const sa = a.seasonNumber ?? 0
        const sb = b.seasonNumber ?? 0
        if (sa !== sb) return sa - sb
        return (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0)
      })
  }

  /** Get posts by tracked show. */
  async getByTrackedShowId(trackedShowId: string): Promise<ScheduledPost[]> {
    const allStatuses: ScheduledPostStatus[] = [
      'pending',
      'scheduled',
      'posting',
      'posted',
      'retrying',
      'failed',
      'cancelled',
    ]
    const results: ScheduledPost[] = []
    for (const status of allStatuses) {
      const posts = await this.getByStatus(status)
      results.push(...posts.filter(p => p.trackedShowId === trackedShowId))
    }
    return results
  }

  /**
   * Claim a post for posting: transition "scheduled" → "posting" ONLY if it is
   * still scheduled and has no redditPostId yet. Returns the claimed post, or
   * null when another scheduler instance already claimed it (status moved off
   * "scheduled") or it was already posted.
   *
   * Guards against duplicate Reddit threads when multiple scheduler processes
   * run concurrently (e.g. dev watch + playtest against the same storage).
   */
  async claimForPosting(id: string): Promise<ScheduledPost | null> {
    const post = await this.getById(id)
    if (!post) return null
    if (post.redditPostId) {
      console.log(
        `[PostRepo] claimForPosting: post "${id}" already posted (redditPostId="${post.redditPostId}") — skip`,
      )
      return null
    }
    if (post.status !== 'scheduled') {
      console.log(
        `[PostRepo] claimForPosting: post "${id}" not claimable (status="${post.status}") — another scheduler instance likely claimed it`,
      )
      return null
    }
    await this.updateStatus(id, 'posting')
    return post
  }

  /** Update the status of a post (state machine transition). */
  async updateStatus(
    id: string,
    newStatus: ScheduledPostStatus,
  ): Promise<ScheduledPost | null> {
    const post = await this.getById(id)
    if (!post) {
      console.warn(
        `[PostRepo] updateStatus: post "${id}" not found, cannot transition to ${newStatus}`,
      )
      return null
    }

    console.log(
      `[PostRepo] status transition: id="${id}" ` +
        `"${post.status}" → "${newStatus}" ` +
        `trackedShowId="${post.trackedShowId}" episodeId="${post.episodeId}"`,
    )

    // Remove from old status index
    await this.storage.hdel(`scheduled:status:${post.status}`, [id])

    // Update and save
    post.status = newStatus
    post.updatedAt = new Date()
    await this.save(post)
    return post
  }

  /** Get posts that are in retrying status and ready for retry. */
  async getRetryablePosts(): Promise<ScheduledPost[]> {
    const posts = await this.getByStatus('retrying')
    return posts.filter(p => p.retryCount < p.maxRetries)
  }

  /** Mark old posted records as archived. */
  async archiveOldPosts(beforeDate: string): Promise<number> {
    const posted = await this.getByStatus('posted')
    const cutoff = new Date(beforeDate)
    let archived = 0
    for (const post of posted) {
      if (post.postedAt && new Date(post.postedAt) < cutoff) {
        await this.updateStatus(post.id, 'archived')
        archived++
      }
    }
    return archived
  }

  /** Delete a scheduled post record. */
  async delete(id: string): Promise<void> {
    const post = await this.getById(id)
    if (!post) return
    await this.storage.hdel(`scheduled:status:${post.status}`, [id])
    await this.storage.del(`scheduled:${id}`)
  }

  /**
   * Delete every failed post record for a tracked show.
   *
   * Failed posts are pure metadata (the post never made it to Reddit, so there
   * is no redditPostId to clean up) — deleting the record is safe and complete.
   * This is used by the on-demand "Clear Failed" action; the periodic
   * CleanupWorker only auto-removes failed posts older than its retention window.
   */
  async deleteFailedForTrackedShow(trackedShowId: string): Promise<number> {
    const failed = await this.getByStatus('failed')
    let deleted = 0
    for (const post of failed) {
      if (post.trackedShowId === trackedShowId) {
        await this.delete(post.id)
        deleted++
      }
    }
    return deleted
  }
}
