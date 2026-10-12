/**
 * Data export/import utilities for backing up and restoring
 * all tracked shows, settings, episodes, and scheduled posts.
 *
 * Export produces a single JSON blob. Import reads it back.
 * Designed for migrating configs between subreddits or
 * disaster recovery.
 */

import type {AppSettings} from '../../shared/models/AppSettings.ts'
import type {Episode} from '../../shared/models/Episode.ts'
import type {ScheduledPost} from '../../shared/models/ScheduledPost.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

export interface ExportData {
  version: 1
  exportedAt: string
  subreddit: string
  settings: AppSettings | null
  trackedShows: TrackedShow[]
  episodes: Record<string, Episode[]> // showId -> episodes[]
  scheduledPosts: ScheduledPost[]
}

/** Export all data for a subreddit. */
export async function exportData(
  storage: StorageService,
  subreddit: string,
): Promise<ExportData> {
  // Settings
  const settingsRaw = await storage.get(`settings:${subreddit}`)
  const settings: AppSettings | null = settingsRaw
    ? JSON.parse(settingsRaw)
    : null

  // Tracked shows
  const trackedIds = await storage.hkeys('tracked:all')
  const trackedRaw = await storage.mget(trackedIds.map(id => `tracked:${id}`))
  const trackedShows: TrackedShow[] = trackedRaw
    .filter((r): r is string => r !== null)
    .map(r => JSON.parse(r) as TrackedShow)
    .filter(t => t.subreddit === subreddit)

  // Episodes for each tracked show
  const episodes: Record<string, Episode[]> = {}
  for (const tracked of trackedShows) {
    const showId = tracked.show.id
    const raw = await storage.hgetall(`episodes:${showId}`)
    if (Object.keys(raw).length > 0) {
      episodes[showId] = Object.values(raw).map(r => JSON.parse(r) as Episode)
    }
  }

  // Scheduled posts for these tracked shows
  const trackedIdSet = new Set(trackedShows.map(t => t.id))
  const allStatuses = [
    'pending',
    'scheduled',
    'posting',
    'posted',
    'retrying',
    'failed',
    'cancelled',
    'archived',
  ] as const
  const scheduledPosts: ScheduledPost[] = []
  for (const status of allStatuses) {
    const ids = await storage.hkeys(`scheduled:status:${status}`)
    if (ids.length === 0) continue
    const raw = await storage.mget(ids.map(id => `scheduled:${id}`))
    for (const r of raw) {
      if (!r) continue
      const post = JSON.parse(r) as ScheduledPost
      if (trackedIdSet.has(post.trackedShowId)) {
        scheduledPosts.push(post)
      }
    }
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    subreddit,
    settings,
    trackedShows,
    episodes,
    scheduledPosts,
  }
}

/** Import data from an export blob. Optionally remap to a different subreddit. */
export async function importData(
  storage: StorageService,
  data: ExportData,
  targetSubreddit?: string,
): Promise<{imported: {shows: number; episodes: number; posts: number}}> {
  const sub = targetSubreddit ?? data.subreddit
  let showsImported = 0
  let episodesImported = 0
  let postsImported = 0

  // Import settings
  if (data.settings) {
    const settings = {...data.settings, subreddit: sub}
    await storage.set(`settings:${sub}`, JSON.stringify(settings))
  }

  // Import tracked shows
  for (const tracked of data.trackedShows) {
    const newTracked = {...tracked, subreddit: sub}
    const newId = newTracked.id
    await storage.set(`tracked:${newId}`, JSON.stringify(newTracked))
    await storage.hset('tracked:all', newId, '1')
    await storage.hset(`tracked:subreddit:${sub}`, newId, '1')
    showsImported++
  }

  // Import episodes
  for (const [showId, eps] of Object.entries(data.episodes)) {
    for (const ep of eps) {
      await storage.hset(
        `episodes:${showId}`,
        ep.externalId,
        JSON.stringify(ep),
      )
      episodesImported++
    }
  }

  // Import scheduled posts
  for (const post of data.scheduledPosts) {
    await storage.set(`scheduled:${post.id}`, JSON.stringify(post))
    await storage.hset(`scheduled:status:${post.status}`, post.id, '1')
    postsImported++
  }

  return {
    imported: {
      shows: showsImported,
      episodes: episodesImported,
      posts: postsImported,
    },
  }
}
