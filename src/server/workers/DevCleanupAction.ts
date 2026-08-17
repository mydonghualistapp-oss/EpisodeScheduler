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
import type {Post} from '@devvit/reddit'
import {reddit} from '@devvit/web/server'
import {TEST_SUBREDDIT} from '../../shared/api.ts'
import type {
  ScheduledPost,
  ScheduledPostStatus,
} from '../../shared/models/ScheduledPost.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import {StorageService} from '../services/storage/StorageService.ts'

// TEMPORARY — playtest subreddit name. Must match devvit.json dev.subreddit
// and src/shared/api.ts TEST_SUBREDDIT.
const PLAYTEST_SUBREDDIT = TEST_SUBREDDIT
// Reddit's getCurrentSubreddit().name returns the display casing (e.g.
// "LanternsTVShow") — subreddit names are case-insensitive, so all
// comparisons use a lowercase form.
const PLAYTEST_SUBREDDIT_LOWER = TEST_SUBREDDIT.toLowerCase()

// Posts to EXCLUDE from deletion — the app's own UI custom post(s).
// Only the exact Reddit post ID of the CURRENT dashboard post is protected.
// The old title-based protection ("episodescheduler") was removed so stale
// duplicate dashboard posts (one is created per install / per "Open Episode
// Scheduler" menu click) can be cleaned up by the dev tool. Update this ID
// after any reinstall that creates a new dashboard post.
const EXCLUDED_POST_IDS = new Set([
  't3_1vq6iy8', // the live dashboard post in r/LanternsTVShow
])

/** True if a post (by full t3_ ID) is protected from deletion. */
function isProtectedPost(fullPostId: string): boolean {
  return EXCLUDED_POST_IDS.has(fullPostId)
}

/**
 * True if the error thrown by reddit.getPostById()/delete() means the post
 * no longer exists on Reddit (already removed manually or by an earlier run).
 * Such posts are "already gone" — not a failure.
 */
function isPostAlreadyGone(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('not found') ||
    lower.includes('404') ||
    lower.includes('does not exist') ||
    lower.includes('no such post') ||
    lower.includes('no longer exists') ||
    lower.includes('was deleted') ||
    lower.includes('has been deleted') ||
    lower.includes('is deleted') ||
    lower.includes('gone')
  )
}

/**
 * True if the app cannot delete a post because it is not the post's author
 * (e.g. "App 'episodescheduler' is not the author of Post t3_..., delete not
 * allowed"). The app's bot account can only author-delete its own posts —
 * these must be removed manually by a moderator.
 */
function isNotAuthorError(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('not the author') ||
    lower.includes('not author') ||
    lower.includes('not allowed') ||
    lower.includes('no permission') ||
    lower.includes('forbidden')
  )
}

// TEMPORARY — result summary.
interface CleanupResult {
  mode: 'dry-run' | 'delete'
  fromDb: number
  fromReddit: number
  total: number
  deleted: number
  alreadyGone: number
  notAuthor: number
  errors: number
  recordsCleaned: number
  posts: {id: string; title: string}[]
}

/**
 * TEMPORARY — Handle the dev cleanup request.
 */
export async function handleDevCleanup(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(
    reqMsg.url ?? '',
    `http://${reqMsg.headers.host ?? 'localhost'}`,
  )
  const isConfirm = url.searchParams.get('confirm') === 'true'
  const mode: 'dry-run' | 'delete' = isConfirm ? 'delete' : 'dry-run'

  try {
    // --- TEMPORARY: Sanity check — ensure we're in the playtest subreddit ---
    const currentSubreddit = await reddit.getCurrentSubreddit()
    if (currentSubreddit.name.toLowerCase() !== PLAYTEST_SUBREDDIT_LOWER) {
      writeJson(
        403,
        {
          error: `SAFETY CHECK: Current subreddit is r/${currentSubreddit.name}, not r/${PLAYTEST_SUBREDDIT}. Refusing to run cleanup outside the playtest subreddit.`,
          status: 403,
        },
        rspMsg,
      )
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

    const allStatuses: ScheduledPostStatus[] = [
      'posted',
      'scheduled',
      'pending',
      'retrying',
      'failed',
      'posting',
    ]
    const allRecords: ScheduledPost[] = []
    for (const status of allStatuses) {
      const records = await postRepo.getByStatus(status)
      allRecords.push(...records)
    }

    const dbPosts = allRecords.filter(
      p =>
        p.redditPostId &&
        p.subreddit.toLowerCase() === PLAYTEST_SUBREDDIT_LOWER,
    )
    console.log(
      `[DevCleanup] TEMPORARY — Strategy A (DB): ${dbPosts.length} records with redditPostId out of ${allRecords.length} total`,
    )

    // --- STRATEGY B: Reddit — get posts by the APP account (not the developer user) ---
    // The app posts as u/episodescheduler (devvit.json name), not as u/MyDonghuaList.
    const APP_REDDIT_USERNAME = 'episodescheduler'
    const redditPosts: Post[] = []
    try {
      const listing = reddit.getPostsByUser({
        username: APP_REDDIT_USERNAME,
        limit: 100,
      })
      for await (const post of listing) {
        if (post.subredditName.toLowerCase() === PLAYTEST_SUBREDDIT_LOWER) {
          redditPosts.push(post)
        }
      }
    } catch (err) {
      console.warn(
        `[DevCleanup] TEMPORARY — Strategy B (Reddit) failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    console.log(
      `[DevCleanup] TEMPORARY — Strategy B (Reddit): ${redditPosts.length} posts by u/${APP_REDDIT_USERNAME} in r/${PLAYTEST_SUBREDDIT}`,
    )

    // --- Merge and deduplicate by reddit post ID ---
    const seenIds = new Set<string>()
    const merged: {redditId: string; title: string}[] = []

    // Add DB records first (skipping protected app UI posts)
    for (const p of dbPosts) {
      const rawId = p.redditPostId!
      const id = rawId.startsWith('t3_') ? rawId : `t3_${rawId}`
      if (isProtectedPost(id)) {
        console.log(
          `[DevCleanup] Skipping protected DB record: ${id} "${p.title}"`,
        )
        continue
      }
      if (!seenIds.has(id)) {
        seenIds.add(id)
        merged.push({redditId: id, title: p.title})
      }
    }

    // Add Reddit API posts (dedup), excluding protected posts
    for (const p of redditPosts) {
      if (!seenIds.has(p.id) && !isProtectedPost(p.id)) {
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
      alreadyGone: 0,
      notAuthor: 0,
      errors: 0,
      recordsCleaned: 0,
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
          console.log(
            `[DevCleanup] TEMPORARY — Deleted: ${redditId} "${title}"`,
          )
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          if (isNotAuthorError(message)) {
            // The app's bot account is not the author of this post — it can only
            // author-delete its own posts. The moderator must remove it manually.
            result.notAuthor++
            console.warn(
              `[DevCleanup] TEMPORARY — Cannot delete (not the app's post): ${redditId} "${title}" — remove manually in Reddit`,
            )
          } else if (isPostAlreadyGone(message)) {
            // The post no longer exists on Reddit (deleted in an earlier run or
            // manually) — the DB record is stale, not a failure.
            result.alreadyGone++
            console.log(
              `[DevCleanup] TEMPORARY — Already removed from Reddit: ${redditId} "${title}"`,
            )
          } else {
            result.errors++
            console.error(
              `[DevCleanup] TEMPORARY — Failed to delete ${redditId}: ${message}`,
            )
          }
        }
      }
    }

    // --- Delete all app-created post records for the playtest subreddit ---
    // The Reddit-side loop above handles actual Reddit posts; this step
    // removes the app's ScheduledPost records — including stale records whose
    // Reddit post no longer exists — so the subreddit is truly reset and the
    // dry-run stops reporting phantom "test posts". Protected app UI posts are
    // never touched (they are not ScheduledPosts, but guard anyway).
    if (mode === 'delete') {
      for (const p of allRecords) {
        if (p.subreddit.toLowerCase() !== PLAYTEST_SUBREDDIT_LOWER) continue
        const rawId = p.redditPostId
        const fullId = rawId
          ? rawId.startsWith('t3_')
            ? rawId
            : `t3_${rawId}`
          : ''
        if (fullId && isProtectedPost(fullId)) {
          console.log(
            `[DevCleanup] Skipping protected DB record: ${fullId} "${p.title}"`,
          )
          continue
        }
        try {
          await postRepo.delete(p.id)
          result.recordsCleaned++
          console.log(`[DevCleanup] Removed DB record: ${p.id} (${p.status})`)
        } catch {
          // ignore — non-critical cleanup
        }
      }
    }

    // --- Final summary ---
    if (mode === 'delete') {
      console.log(
        `[DevCleanup] TEMPORARY — DONE. Deleted ${result.deleted} test posts, ` +
          `${result.alreadyGone} already removed from Reddit, ` +
          `${result.notAuthor} not the app's post (remove manually), ` +
          `${result.errors} errors. ${result.recordsCleaned} DB records cleaned.`,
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
            summary:
              `Deleted ${result.deleted} test posts. ` +
              `${result.alreadyGone} already removed from Reddit. ` +
              `${result.notAuthor} could not be deleted by the app (not its post) — remove them manually in Reddit. ` +
              `${result.recordsCleaned} records cleaned up.`,
            deleted: result.deleted,
            alreadyGone: result.alreadyGone,
            notAuthor: result.notAuthor,
            errors: result.errors,
            totalFound: result.total,
            recordsCleaned: result.recordsCleaned,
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
