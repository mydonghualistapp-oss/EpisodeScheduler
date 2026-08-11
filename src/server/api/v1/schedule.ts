/**
 * API v1 handler for schedule-related endpoints.
 * Prefix: /api/v1/schedule
 *
 * GET /api/v1/schedule          — Get upcoming scheduled posts
 * POST /api/v1/schedule/trigger — Manually trigger due posts (playtest only)
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {PartialJsonValue} from '@devvit/web/shared'
import {reddit} from '@devvit/web/server'
import type {GetScheduleRsp, ScheduleItem} from '../../../shared/api.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {ScheduleService} from '../../services/schedule/ScheduleService.ts'
import {RedditPostService} from '../../services/reddit/RedditPostService.ts'
import {PostRepository} from '../../repositories/PostRepository.ts'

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

    const rawResults = await storage.mget(allIds.map((id) => `scheduled:${id}`))
    const data: ScheduleItem[] = rawResults
      .filter((r): r is string => r !== null)
      .map((r) => {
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
      .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())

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
  reqMsg: IncomingMessage,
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
    const isMod = mods.some((m) => m.username === username)
    if (!isMod) {
      writeJson(
        403,
        {error: `User u/${username} is not a moderator of r/${subreddit.name}`, status: 403},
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
      writeJson(400, {error: `Cannot retry post in "${post.status}" status`, status: 400}, rspMsg)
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
      writeJson(400, {error: 'Post has not been submitted to Reddit yet', status: 400}, rspMsg)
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

/** POST /api/v1/schedule/edit — edit the body of an existing Reddit post. */
export async function handleEditPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{postId: string; newBody: string}>(reqMsg)
    if (!body.postId || !body.newBody) {
      writeJson(400, {error: 'Missing postId or newBody', status: 400}, rspMsg)
      return
    }
    const postRepo = new PostRepository(storage)
    const post = await postRepo.getById(body.postId)
    if (!post) {
      writeJson(404, {error: 'Post not found', status: 404}, rspMsg)
      return
    }
    if (!post.redditPostId) {
      writeJson(400, {error: 'Post has not been submitted to Reddit yet', status: 400}, rspMsg)
      return
    }
    await redditPostService.editPost(post.redditPostId, body.newBody)
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Edit failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  for await (const chunk of reqMsg) {
    chunks.push(chunk as Uint8Array)
  }
  return JSON.parse(`${Buffer.concat(chunks)}`)
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}