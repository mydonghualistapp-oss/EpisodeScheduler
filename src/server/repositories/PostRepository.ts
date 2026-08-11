/**
 * Repository for ScheduledPost data persistence.
 *
 * Storage pattern:
 *   scheduled:{id} — JSON string of ScheduledPost
 *   scheduled:status:{status} — Hash of {postId -> '1'}
 */
import type {ScheduledPost, ScheduledPostStatus} from '../../shared/models/ScheduledPost.ts'
import {StorageService} from '../services/storage/StorageService.ts'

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
    const raw = await this.storage.mget(ids.map((id) => `scheduled:${id}`))
    return raw.filter((r): r is string => r !== null).map((r) => JSON.parse(r) as ScheduledPost)
  }

  /** Get all posts due for execution (scheduled status with scheduledAt <= now). */
  async getDuePosts(): Promise<ScheduledPost[]> {
    const posts = await this.getByStatus('scheduled')
    const now = new Date()
    return posts.filter((p) => new Date(p.scheduledAt) <= now)
  }

  /** Get posts by tracked show. */
  async getByTrackedShowId(trackedShowId: string): Promise<ScheduledPost[]> {
    const allStatuses: ScheduledPostStatus[] = ['pending', 'scheduled', 'posting', 'posted', 'retrying', 'failed', 'cancelled']
    const results: ScheduledPost[] = []
    for (const status of allStatuses) {
      const posts = await this.getByStatus(status)
      results.push(...posts.filter((p) => p.trackedShowId === trackedShowId))
    }
    return results
  }

  /** Update the status of a post (state machine transition). */
  async updateStatus(id: string, newStatus: ScheduledPostStatus): Promise<ScheduledPost | null> {
    const post = await this.getById(id)
    if (!post) {
      console.warn(`[PostRepo] updateStatus: post "${id}" not found, cannot transition to ${newStatus}`)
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
    return posts.filter((p) => p.retryCount < p.maxRetries)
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
}