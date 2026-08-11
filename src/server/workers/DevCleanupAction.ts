// ============================================================================
// TEMPORARY — Developer-only cleanup action for playtest post deletion.
// Remove this entire file and its route registration in server.ts after use.
//
// Purpose: Permanently deletes all Reddit posts created by this Devvit app
// in the playtest subreddit, to reset the subreddit to a clean state.
//
// Uses TWO strategies to find posts:
//   A. PostRepository (Redis) — scans all statuses for records with redditPostId
//   B. reddit.getPostsByUser() — queries Reddit directly for every post by the
//      app account. This catches posts that exist on Reddit but whose database
//      records were already cleaned up or never had a redditPostId.
//
// Both lists are merged and deduplicated before deletion.
//
// Usage:
//   GET  /api/v1/dev/cleanup            — dry-run preview (lists matching posts)
//   POST /api/v1/dev/cleanup?confirm=true — actually delete all matching posts
//
// Do NOT use in production. Do NOT point at non-playtest subreddits.
// ============================================================================

import type {IncomingMessage, ServerResponse} from 'node:http'
import {reddit} from '@devvit/web/server'
import type {Post} from '@devvit/reddit'
import {StorageService} from '../services/storage/StorageService.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import type {ScheduledPost, ScheduledPostStatus} from '../../shared/models/ScheduledPost.ts'

// TEMPORARY — playtest subreddit name. Must match devvit.json dev.subreddit.
const PLAYTEST_SUBREDDIT = 'episodescheduler_dev'

// Posts to EXCLUDE from deletion (app UI post, etc.)
const EXCLUDED_TITLES = new Set([
  'episodescheduler', // the app's own UI custom post
])

// TEMPORARY — result summary.
interface CleanupResult {
  mode: 'dry-run' | 'delete'
  fromDb: number
  fromReddit: number
  total: number
  deleted: number
  errors: number
  posts: {id: string; title: string}[]
}

/**
 * TEMPORARY — Handle the dev cleanup request.
 */
export async function handleDevCleanup(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(reqMsg.url ?? '', `http://${reqMsg.headers.host ?? 'localhost'}`)
  const isConfirm = url.searchParams.get('confirm') === 'true'
  const mode: 'dry-run' | 'delete' = isConfirm ? 'delete' : 'dry-run'

  try {
    // --- TEMPORARY: Sanity check — ensure we're in the playtest subreddit ---
    const currentSubreddit = await reddit.getCurrentSubreddit()
    if (currentSubreddit.name !== PLAYTEST_SUBREDDIT) {
      writeJson(403, {
        error: `SAFETY CHECK: Current subreddit is r/${currentSubreddit.name}, not r/${PLAYTEST_SUBREDDIT}. Refusing to run cleanup outside the playtest subreddit.`,
        status: 403,
      }, rspMsg)
      return
    }

    const appUsername = await reddit.getCurrentUsername()
    console.log(
      `[DevCleanup] TEMPORARY — Starting ${mode} in r/${PLAYTEST_SUBREDDIT} as u/${appUsername}`,
    )
    console.log(
      '[DevCleanup] TEMPORARY — WARNING: This will permanently delete posts. Remove this code after use.',
    )

    // --- STRATEGY A: Database records ---
    const storage = new StorageService()
    const postRepo = new PostRepository(storage)

    const allStatuses: ScheduledPostStatus[] = ['posted', 'scheduled', 'pending', 'retrying', 'failed', 'posting']
    const allRecords: ScheduledPost[] = []
    for (const status of allStatuses) {
      const records = await postRepo.getByStatus(status)
      allRecords.push(...records)
    }

    const dbPosts = allRecords.filter(
      (p) => p.redditPostId && p.subreddit === PLAYTEST_SUBREDDIT,
    )
    console.log(
      `[DevCleanup] TEMPORARY — Strategy A (DB): ${dbPosts.length} records with redditPostId out of ${allRecords.length} total`,
    )

    // --- STRATEGY B: Reddit — get posts by the APP account (not the developer user) ---
    // The app posts as u/episodescheduler (devvit.json name), not as u/MyDonghuaList.
    const APP_REDDIT_USERNAME = 'episodescheduler'
    const redditPosts: Post[] = []
    try {
      const listing = reddit.getPostsByUser({username: APP_REDDIT_USERNAME, limit: 100})
      for await (const post of listing) {
        if (post.subredditName === PLAYTEST_SUBREDDIT) {
          redditPosts.push(post)
        }
      }
    } catch (err) {
      console.warn(`[DevCleanup] TEMPORARY — Strategy B (Reddit) failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    console.log(
      `[DevCleanup] TEMPORARY — Strategy B (Reddit): ${redditPosts.length} posts by u/${APP_REDDIT_USERNAME} in r/${PLAYTEST_SUBREDDIT}`,
    )

    // --- Merge and deduplicate by reddit post ID ---
    const seenIds = new Set<string>()
    const merged: {redditId: string; title: string}[] = []

    // Add DB records first
    for (const p of dbPosts) {
      const id = p.redditPostId!.startsWith('t3_') ? p.redditPostId! : `t3_${p.redditPostId!}`
      if (!seenIds.has(id)) {
        seenIds.add(id)
        merged.push({redditId: id, title: p.title})
      }
    }

    // Add Reddit API posts (dedup), excluding protected posts
    for (const p of redditPosts) {
      if (!seenIds.has(p.id) && !EXCLUDED_TITLES.has(p.title)) {
        seenIds.add(p.id)
        merged.push({redditId: p.id, title: p.title})
      }
    }

    console.log(
      `[DevCleanup] TEMPORARY — Merged: ${merged.length} unique posts (${dbPosts.length} from DB, ${redditPosts.length} from Reddit)`,
    )

    const result: CleanupResult = {
      mode,
      fromDb: dbPosts.length,
      fromReddit: redditPosts.length,
      total: merged.length,
      deleted: 0,
      errors: 0,
      posts: [],
    }

    // --- Process each unique post ---
    let index = 0
    for (const {redditId, title} of merged) {
      index++
      console.log(
        `[DevCleanup] TEMPORARY — (${index}/${merged.length}) ${mode === 'delete' ? 'DELETING' : 'WOULD DELETE'}: "${title}" (${redditId})`,
      )

      result.posts.push({id: redditId, title})

      if (mode === 'delete') {
        try {
          const post = await reddit.getPostById(redditId as `t3_${string}`)
          await post.delete()
          result.deleted++
          console.log(`[DevCleanup] TEMPORARY — Deleted: ${redditId} "${title}"`)
        } catch (err) {
          result.errors++
          const message = err instanceof Error ? err.message : String(err)
          console.error(
            `[DevCleanup] TEMPORARY — Failed to delete ${redditId}: ${message}`,
          )
        }
      }
    }

    // --- Also update remaining DB records to cancelled ---
    if (mode === 'delete') {
      for (const p of allRecords) {
        if (p.status !== 'cancelled' && p.subreddit === PLAYTEST_SUBREDDIT) {
          try {
            await postRepo.updateStatus(p.id, 'cancelled')
          } catch {
            // ignore — non-critical cleanup
          }
        }
      }
    }

    // --- Final summary ---
    if (mode === 'delete') {
      console.log(
        `[DevCleanup] TEMPORARY — DONE. Deleted ${result.deleted} test posts. (${result.errors} errors)`,
      )
      console.log(
        '[DevCleanup] TEMPORARY — Remove src/server/workers/DevCleanupAction.ts and its route in server.ts now.',
      )
    } else {
      console.log(
        `[DevCleanup] TEMPORARY — DRY RUN COMPLETE. ${merged.length} posts would be deleted (${dbPosts.length} from DB, ${redditPosts.length} from Reddit).`,
      )
      console.log(
        '[DevCleanup] TEMPORARY — To actually delete, POST to this endpoint with ?confirm=true',
      )
    }

    const responseBody: Record<string, unknown> =
      mode === 'delete'
        ? {
            success: true,
            mode: 'delete',
            summary: `Deleted ${result.deleted} test posts.`,
            deleted: result.deleted,
            errors: result.errors,
            totalFound: result.total,
            posts: result.posts,
          }
        : {
            success: true,
            mode: 'dry-run',
            summary: `Would delete ${result.total} test posts (${result.fromDb} from DB, ${result.fromReddit} from Reddit). POST with ?confirm=true to execute.`,
            matched: result.total,
            fromDb: result.fromDb,
            fromReddit: result.fromReddit,
            posts: result.posts,
          }

    writeJson(200, responseBody, rspMsg)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[DevCleanup] TEMPORARY — Fatal error: ${message}`)
    writeJson(500, {error: message, status: 500}, rspMsg)
  }
}

// ============================================================================
// TEMPORARY — Helper. Remove when deleting this file.
// ============================================================================
function writeJson(
  status: number,
  json: Record<string, unknown>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}