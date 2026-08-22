/**
 * API v1 handler for schedule-related endpoints.
 * Prefix: /api/v1/schedule
 *
 * GET /api/v1/schedule              — Get upcoming scheduled posts
 * POST /api/v1/schedule/trigger     — Manually trigger due posts (playtest only)
 * GET /api/v1/schedule/post-content — Fetch current Reddit post title/body for editing
 * POST /api/v1/schedule/edit        — Edit the title/body of an existing Reddit post
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import {reddit} from '@devvit/web/server'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {GetScheduleRsp, ScheduleItem} from '../../../shared/api.ts'
import {readJson, writeJson} from '../../utils/httpUtils.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {PostRepository} from '../../repositories/PostRepository.ts'
import {
  RedditApiError,
  RedditPostService,
} from '../../services/reddit/RedditPostService.ts'
import {ScheduleService} from '../../services/schedule/ScheduleService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {EpisodeWorker} from '../../workers/EpisodeWorker.ts'

const storage = new StorageService()
const scheduleService = new ScheduleService(storage)
const redditPostService = new RedditPostService()
scheduleService.setRedditPostService(redditPostService)

export async function handleGetSchedule(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    // Get pending/scheduled post IDs
    const pendingIds = await storage.hkeys('scheduled:status:pending')
    const scheduledIds = await storage.hkeys('scheduled:status:scheduled')
    const allIds = [...pendingIds, ...scheduledIds]

    if (allIds.length === 0) {
      const rsp: GetScheduleRsp = {success: true, data: []}
      writeJson(200, rsp, rspMsg)
      return
    }

    const rawResults = await storage.mget(allIds.map(id => `scheduled:${id}`))
    const data: ScheduleItem[] = rawResults
      .filter((r): r is string => r !== null)
      .map(r => {
        const p = JSON.parse(r)
        return {
          id: p.id,
          title: p.title,
          showTitle: p.showTitle ?? 'Unknown',
          seasonNumber: p.seasonNumber ?? 1,
          episodeNumber: p.episodeNumber ?? 1,
          scheduledAt: p.scheduledAt,
          status: p.status,
        }
      })
      .sort(
        (a, b) =>
          new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
      )

    const rsp: GetScheduleRsp = {success: true, data}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Schedule query failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: GetScheduleRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

/**
 * POST /api/v1/schedule/trigger
 * Manually trigger posting of due episodes.
 * Useful during playtest — avoids waiting for the 15-minute scheduler tick.
 *
 * Authorization: Only subreddit moderators can trigger posting.
 * Uses `reddit.getCurrentUsername()` and `reddit.getModerators()`
 * to verify the caller has moderator access.
 */
export async function handleTriggerSchedule(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    // --- Authorization check ---
    const username = await reddit.getCurrentUsername()
    if (!username) {
      writeJson(403, {error: 'Not authenticated', status: 403}, rspMsg)
      return
    }

    // Get the current subreddit
    const subreddit = await reddit.getCurrentSubreddit()

    // Verify the caller is a moderator of the subreddit
    const mods = await subreddit.getModerators({limit: 1000}).all()
    const isMod = mods.some(m => m.username === username)
    if (!isMod) {
      writeJson(
        403,
        {
          error: `User u/${username} is not a moderator of r/${subreddit.name}`,
          status: 403,
        },
        rspMsg,
      )
      return
    }

    // --- Execute ---
    const posted = await scheduleService.executeDuePosts()
    const rsp = {success: true as const, posted}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Trigger failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/retry — reset a failed post back to pending so it retries. */
export async function handleRetryPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{postId: string}>(reqMsg)
    if (!body.postId) {
      writeJson(400, {error: 'Missing postId', status: 400}, rspMsg)
      return
    }
    const postRepo = new PostRepository(storage)
    const post = await postRepo.getById(body.postId)
    if (!post) {
      writeJson(404, {error: 'Post not found', status: 404}, rspMsg)
      return
    }
    if (post.status !== 'failed' && post.status !== 'retrying') {
      writeJson(
        400,
        {error: `Cannot retry post in "${post.status}" status`, status: 400},
        rspMsg,
      )
      return
    }
    // Reset to pending to re-enter the scheduling pipeline
    post.retryCount = 0
    post.errorMessage = undefined
    await postRepo.updateStatus(post.id, 'pending')
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Retry failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/post-now — immediately post an episode discussion
 *  thread, bypassing the scheduled time. Eligibility is enforced in
 *  ScheduleService.postNow (refuses already-posted/cancelled/archived). */
export async function handlePostNow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{postId: string}>(reqMsg)
    if (!body.postId) {
      writeJson(400, {error: 'Missing postId', status: 400}, rspMsg)
      return
    }
    const result = await scheduleService.postNow(body.postId)
    if (!result.success) {
      writeJson(
        400,
        {error: result.message ?? 'Failed to post now', status: 400},
        rspMsg,
      )
      return
    }
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Post now failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/clear-failed — remove stuck failed post records for a tracked show.
 * Optional `resetEpisodes: true` also wipes the show's episode records and re-syncs them
 * from the provider (used to clear contaminated episode data from earlier bugs). */
export async function handleClearFailedPosts(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    // Only subreddit moderators may clear data.
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const body = await readJson<{
      trackedShowId: string
      resetEpisodes?: boolean
    }>(reqMsg)
    if (!body.trackedShowId) {
      writeJson(400, {error: 'Missing trackedShowId', status: 400}, rspMsg)
      return
    }

    const raw = await storage.get(`tracked:${body.trackedShowId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow

    // 1) Delete every failed post record — they are pure metadata (no Reddit
    //    post was ever created for them), so removal is safe and complete.
    const postRepo = new PostRepository(storage)
    const cleared = await postRepo.deleteFailedForTrackedShow(
      body.trackedShowId,
    )

    // 2) Optional: wipe the show's episode hash + indexes and re-discover from
    //    the provider so only genuine episodes for THIS show remain.
    let episodesReset = 0
    if (body.resetEpisodes) {
      const episodeRepo = new EpisodeRepository(storage)
      await episodeRepo.deleteByShowId(tracked.show.id)
      const episodeWorker = new EpisodeWorker(storage)
      const posts = await episodeWorker.discoverNewEpisodesForShow(tracked)
      episodesReset = posts.length
      console.log(
        `[schedule] Reset episodes for "${tracked.show.title}" ` +
          `(${tracked.show.id}): ${episodesReset} posts scheduled after re-sync`,
      )
    }

    writeJson(200, {success: true as const, cleared, episodesReset}, rspMsg)
  } catch (err) {
    const msg = `Clear failed posts failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/clear-all-failed — delete ALL failed/retrying post records.
 *  This is a global cleanup for orphaned failed posts whose tracked show was
 *  already removed. Failed posts never reached Reddit, so deletion is safe. */
export async function handleClearAllFailedPosts(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const postRepo = new PostRepository(storage)
    const [failed, retrying] = await Promise.all([
      postRepo.getByStatus('failed'),
      postRepo.getByStatus('retrying'),
    ])
    let deleted = 0
    for (const post of [...failed, ...retrying]) {
      await postRepo.delete(post.id).catch(() => {})
      deleted++
    }
    console.log(`[schedule] Cleared all failed posts: ${deleted} deleted`)
    writeJson(200, {success: true as const, deleted}, rspMsg)
  } catch (err) {
    const msg = `Clear all failed posts failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/delete — delete a Reddit post by its redditPostId. */
export async function handleDeletePost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{postId: string}>(reqMsg)
    if (!body.postId) {
      writeJson(400, {error: 'Missing postId', status: 400}, rspMsg)
      return
    }
    const postRepo = new PostRepository(storage)
    const post = await postRepo.getById(body.postId)
    if (!post) {
      writeJson(404, {error: 'Post not found', status: 404}, rspMsg)
      return
    }
    if (!post.redditPostId) {
      writeJson(
        400,
        {error: 'Post has not been submitted to Reddit yet', status: 400},
        rspMsg,
      )
      return
    }
    await redditPostService.deletePost(post.redditPostId)
    await postRepo.updateStatus(post.id, 'cancelled')
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Delete failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/edit — edit the title/body of an existing Reddit post. */
export async function handleEditPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{
      postId: string
      newTitle?: string
      newBody: string
    }>(reqMsg)
    if (!body.postId || !body.newBody) {
      writeJson(400, {error: 'Missing postId or newBody', status: 400}, rspMsg)
      return
    }
    if (body.newBody.trim().length === 0) {
      writeJson(400, {error: 'Post body cannot be empty', status: 400}, rspMsg)
      return
    }

    // Only subreddit moderators may edit posts.
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const postRepo = new PostRepository(storage)
    const post = await postRepo.getById(body.postId)
    if (!post) {
      writeJson(404, {error: 'Post not found', status: 404}, rspMsg)
      return
    }
    if (post.subreddit !== auth.subredditName) {
      writeJson(
        403,
        {error: 'Post does not belong to this subreddit', status: 403},
        rspMsg,
      )
      return
    }
    if (post.status !== 'posted') {
      writeJson(
        400,
        {error: `Cannot edit post in "${post.status}" status`, status: 400},
        rspMsg,
      )
      return
    }
    if (!post.redditPostId) {
      writeJson(
        400,
        {error: 'Post has not been submitted to Reddit yet', status: 400},
        rspMsg,
      )
      return
    }

    await redditPostService.editPost(
      post.redditPostId,
      body.newBody,
      body.newTitle,
    )
    console.log(
      `[Schedule] Edited post: scheduledPostId="${body.postId}" redditPostId="${post.redditPostId}"`,
    )
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    // Surface platform-level failures (e.g. Reddit refusing a title change)
    // with a useful message and an appropriate status instead of a generic 500.
    if (err instanceof RedditApiError) {
      const status =
        err.code === 'NOT_FOUND'
          ? 404
          : err.code === 'TITLE_EDIT_UNSUPPORTED'
            ? 400
            : 500
      console.error(
        `Edit failed: ${err.message} (code=${err.code ?? 'unknown'})`,
      )
      writeJson(status, {error: err.message, status}, rspMsg)
      return
    }
    const msg = `Edit failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/**
 * GET /api/v1/schedule/post-content?postId=...
 * Fetch the CURRENT Reddit post title/body for the edit dialog.
 *
 * The ScheduledPost model does not persist the post body, so this endpoint
 * reads the live Reddit post (source of truth) and returns just what the
 * editor needs. Only subreddit moderators can fetch it, and only for a
 * ScheduledPost that exists, belongs to this subreddit, is in "posted"
 * status, and has a redditPostId. A client-supplied redditPostId is never
 * trusted — it is always resolved from the stored ScheduledPost.
 */
export async function handleGetPostContent(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const postId = url.searchParams.get('postId')
    if (!postId) {
      writeJson(400, {error: 'Missing postId', status: 400}, rspMsg)
      return
    }

    // Only subreddit moderators may edit posts.
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const postRepo = new PostRepository(storage)
    const post = await postRepo.getById(postId)
    if (!post) {
      writeJson(404, {error: 'Post not found', status: 404}, rspMsg)
      return
    }
    if (post.subreddit !== auth.subredditName) {
      writeJson(
        403,
        {error: 'Post does not belong to this subreddit', status: 403},
        rspMsg,
      )
      return
    }
    if (post.status !== 'posted') {
      writeJson(
        400,
        {error: `Cannot edit post in "${post.status}" status`, status: 400},
        rspMsg,
      )
      return
    }
    if (!post.redditPostId) {
      writeJson(
        400,
        {error: 'Post has not been submitted to Reddit yet', status: 400},
        rspMsg,
      )
      return
    }

    const content = await redditPostService.getPostContent(post.redditPostId)
    writeJson(
      200,
      {
        success: true as const,
        data: {title: content.title, body: content.body},
      },
      rspMsg,
    )
  } catch (err) {
    if (err instanceof RedditApiError) {
      const status = err.code === 'NOT_FOUND' ? 404 : 500
      console.error(
        `Fetch post content failed: ${err.message} (code=${err.code ?? 'unknown'})`,
      )
      writeJson(status, {error: err.message, status}, rspMsg)
      return
    }
    const msg = `Fetch post content failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/**
 * Verify the caller is a moderator of the current subreddit (same permission
 * check used by handleTriggerSchedule). Writes the 403 response itself on
 * failure.
 */
type ModCheck = {ok: true; subredditName: string} | {ok: false}

export async function requireModerator(
  rspMsg: ServerResponse,
): Promise<ModCheck> {
  const username = await reddit.getCurrentUsername()
  if (!username) {
    writeJson(403, {error: 'Not authenticated', status: 403}, rspMsg)
    return {ok: false}
  }

  const subreddit = await reddit.getCurrentSubreddit()
  const mods = await subreddit.getModerators({limit: 1000}).all()
  const isMod = mods.some(m => m.username === username)
  if (!isMod) {
    writeJson(
      403,
      {
        error: `User u/${username} is not a moderator of r/${subreddit.name}`,
        status: 403,
      },
      rspMsg,
    )
    return {ok: false}
  }

  return {ok: true, subredditName: subreddit.name}
}


