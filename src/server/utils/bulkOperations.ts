/**
 * Bulk operations for batch tracking, syncing, and managing shows.
 * Each operation runs with controlled concurrency to avoid overwhelming
 * the Reddit API and external providers.
 */

import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import {RedditPostService} from '../services/reddit/RedditPostService.ts'
import {ScheduleService} from '../services/schedule/ScheduleService.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {SyncWorker} from '../workers/SyncWorker.ts'

const MAX_CONCURRENT = 3

/** Run async tasks with controlled concurrency. */
async function mapWithConcurrency<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  concurrency: number,
): Promise<R[]> {
  const results: R[] = []
  const executing = new Set<Promise<void>>()

  for (const item of items) {
    const p = fn(item).then(r => {
      results.push(r)
    })
    const tracked = p.then(() => {
      executing.delete(tracked)
    })
    executing.add(tracked)
    if (executing.size >= concurrency) {
      await Promise.race(executing)
    }
  }

  await Promise.all(executing)
  return results
}

/** Bulk untrack multiple shows. Returns count of successfully untracked shows. */
export async function bulkUntrack(
  storage: StorageService,
  trackedIds: string[],
  subreddit: string,
): Promise<{succeeded: number; failed: number}> {
  const scheduleService = new ScheduleService(storage)
  const episodeRepo = new EpisodeRepository(storage)
  let succeeded = 0
  let failed = 0

  for (const id of trackedIds) {
    try {
      const raw = await storage.get(`tracked:${id}`)
      if (!raw) {
        failed++
        continue
      }
      const tracked = JSON.parse(raw) as TrackedShow

      // Cancel pending/scheduled posts
      await scheduleService.cancelPendingPosts(id)
      // Delete episodes
      if (tracked.show?.id) {
        await episodeRepo.deleteByShowId(tracked.show.id).catch(() => {})
      }
      // Remove tracking records
      await storage.del(`tracked:${id}`)
      await storage.hdel('tracked:all', [id])
      if (subreddit) {
        await storage.hdel(`tracked:subreddit:${subreddit}`, [id])
      }
      succeeded++
    } catch {
      failed++
    }
  }

  return {succeeded, failed}
}

/** Bulk sync multiple shows. Returns count of shows that were synced. */
export async function bulkSync(
  storage: StorageService,
  trackedIds: string[],
): Promise<{synced: number; failed: number}> {
  const syncWorker = new SyncWorker(storage)
  let synced = 0
  let failed = 0

  const results = await mapWithConcurrency(
    trackedIds,
    async id => {
      try {
        const raw = await storage.get(`tracked:${id}`)
        if (!raw) return 'failed' as const
        const tracked = JSON.parse(raw) as TrackedShow
        await syncWorker.syncShow(tracked)
        return 'synced' as const
      } catch {
        return 'failed' as const
      }
    },
    MAX_CONCURRENT,
  )

  for (const r of results) {
    if (r === 'synced') synced++
    else failed++
  }

  return {synced, failed}
}

/** Bulk delete Reddit posts for multiple shows. */
export async function bulkDeletePosts(
  storage: StorageService,
  trackedIds: string[],
): Promise<{deleted: number; failed: number}> {
  const postRepo = new PostRepository(storage)
  const redditPostService = new RedditPostService()
  let deleted = 0
  let failed = 0

  for (const id of trackedIds) {
    const posts = await postRepo.getByTrackedShowId(id)
    for (const post of posts) {
      if (post.status === 'posted' && post.redditPostId) {
        try {
          await redditPostService.deletePost(post.redditPostId)
          deleted++
        } catch {
          failed++
        }
      }
      await postRepo.delete(post.id).catch(() => {})
    }
  }

  return {deleted, failed}
}
