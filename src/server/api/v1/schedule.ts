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
import type {GetScheduleRsp, ScheduleItem} from '../../../shared/api.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {PostRepository} from '../../repositories/PostRepository.ts'
import {ImageUploadService} from '../../services/ImageUploadService.ts'
import {
  extractEmbeddedImages,
  RedditApiError,
  RedditPostService,
} from '../../services/reddit/RedditPostService.ts'
import {ScheduleService} from '../../services/schedule/ScheduleService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {readJson, writeJson} from '../../utils/httpUtils.ts'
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

/** POST /api/v1/schedule/repost — re-post an episode whose Reddit post was deleted.
 *  Resets the storage record and creates a fresh Reddit post. */
export async function handleRepostPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{postId: string}>(reqMsg)
    if (!body.postId) {
      writeJson(400, {error: 'Missing postId', status: 400}, rspMsg)
      return
    }
    const result = await scheduleService.repostPost(body.postId)
    if (!result.success) {
      writeJson(
        400,
        {error: result.message ?? 'Failed to re-post', status: 400},
        rspMsg,
      )
      return
    }
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Re-post failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/reconcile — fix storage to match Reddit reality.
 * Checks cancelled posts against Reddit, fixes live ones, cleans up duplicates. */
export async function handleReconcile(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{trackedShowId: string; dryRun?: boolean}>(
      reqMsg,
    )
    if (!body.trackedShowId) {
      writeJson(400, {error: 'Missing trackedShowId', status: 400}, rspMsg)
      return
    }
    const result = await scheduleService.reconcileShowPosts(
      body.trackedShowId,
      body.dryRun,
    )
    writeJson(200, {success: true as const, data: result}, rspMsg)
  } catch (err) {
    const msg = `Reconcile failed: ${err instanceof Error ? err.message : String(err)}`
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
  _reqMsg: IncomingMessage,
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

/** POST /api/v1/schedule/clean-duplicates — remove duplicate posted records for an episode.
 *  Keeps the most recently created record; deletes the rest from Reddit and storage. */
export async function handleCleanDuplicates(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{episodeId: string; trackedShowId: string}>(
      reqMsg,
    )
    if (!body.episodeId || !body.trackedShowId) {
      writeJson(
        400,
        {error: 'Missing episodeId or trackedShowId', status: 400},
        rspMsg,
      )
      return
    }
    const postRepo = new PostRepository(storage)
    const allPosts = await postRepo.getByTrackedShowId(body.trackedShowId)
    const episodePosts = allPosts
      .filter(
        p =>
          p.episodeId === body.episodeId &&
          p.status === 'posted' &&
          p.redditPostId,
      )
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )
    if (episodePosts.length <= 1) {
      writeJson(200, {success: true as const, deleted: 0}, rspMsg)
      return
    }
    // Keep the first (most recent), delete the rest
    const toDelete = episodePosts.slice(1)
    let deleted = 0
    for (const dup of toDelete) {
      try {
        if (dup.redditPostId) {
          await redditPostService.deletePost(dup.redditPostId)
        }
        await postRepo.updateStatus(dup.id, 'cancelled')
        deleted++
      } catch (err) {
        console.warn(`[CleanDuplicates] Failed to delete ${dup.id}:`, err)
      }
    }
    console.log(
      `[CleanDuplicates] Removed ${deleted} duplicate(s) for episode ${body.episodeId}`,
    )
    writeJson(200, {success: true as const, deleted}, rspMsg)
  } catch (err) {
    const msg = `Clean duplicates failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/clean-hub-duplicates — find and delete orphaned hub posts.
 *  Hub posts are "Discussion Hub" stickied posts that aren't the current
 *  hubPostId for any tracked show. This endpoint removes them from Reddit
 *  and marks them as deleted in storage. */
export async function handleCleanHubDuplicates(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const subreddit = await reddit.getCurrentSubreddit()
    // Collect all current hubPostIds from tracked shows
    const validHubIds = new Set<string>()
    const trackedIds = await storage.hkeys('tracked:all')
    for (const id of trackedIds) {
      const raw = await storage.get(`tracked:${id}`)
      if (!raw) continue
      const tracked = JSON.parse(raw) as TrackedShow
      if (tracked.hubPostId) validHubIds.add(tracked.hubPostId)
    }
    // Find "Discussion Hub" posts via search, then check stickied status
    const searchResults = await (subreddit as any).searchPosts({
      query: 'title:"Episode Discussion Hub"',
      sort: 'new',
      limit: 50,
    })
    const orphans: string[] = []
    for await (const post of searchResults) {
      const postId: string = (post as any).id ?? ''
      const title: string = (post as any).title ?? ''
      const isStickied: boolean = (post as any).stickied ?? false
      if (
        title.includes('Episode Discussion Hub') &&
        isStickied &&
        !validHubIds.has(postId)
      ) {
        orphans.push(postId)
      }
    }
    if (orphans.length === 0) {
      writeJson(200, {success: true as const, deleted: 0}, rspMsg)
      return
    }
    let deleted = 0
    for (const orphanId of orphans) {
      try {
        await redditPostService.deletePost(orphanId)
        deleted++
        console.log(`[CleanHubDuplicates] Deleted orphaned hub ${orphanId}`)
      } catch (err) {
        console.warn(`[CleanHubDuplicates] Failed to delete ${orphanId}:`, err)
      }
    }
    writeJson(200, {success: true as const, deleted}, rspMsg)
  } catch (err) {
    const msg = `Clean hub duplicates failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/scan-reddit-duplicates — search Reddit for episode posts
 *  that have duplicate titles for a tracked show.  Returns duplicates found
 *  on Reddit (including phantom ones missing from storage). */
export async function handleScanRedditDuplicates(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{trackedShowId: string}>(reqMsg)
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
    const showTitle = tracked.show.title

    // Collect known Reddit post IDs from storage
    const postRepo = new PostRepository(storage)
    const allPosts = await postRepo.getByTrackedShowId(body.trackedShowId)
    const knownRedditIds = new Set(
      allPosts
        .filter(p => p.status === 'posted' && p.redditPostId)
        .map(p => p.redditPostId!),
    )

    // Search Reddit for episode posts by this show
    const subreddit = await reddit.getCurrentSubreddit()
    const searchResults = await (subreddit as any).searchPosts({
      query: `title:"${showTitle}" "Episode Discussion" -title:"Hub"`,
      sort: 'new',
      limit: 100,
    })

    // Group Reddit posts by normalized title
    const titleToRedditPosts = new Map<
      string,
      Array<{id: string; title: string; created: number}>
    >()
    for await (const post of searchResults) {
      const postId = (post as any).id ?? ''
      const title = (post as any).title ?? ''
      const created = (post as any).created_utc ?? 0
      // Normalize: trim and lowercase for grouping
      const norm = title.trim().toLowerCase()
      if (!titleToRedditPosts.has(norm)) {
        titleToRedditPosts.set(norm, [])
      }
      titleToRedditPosts.get(norm)!.push({id: postId, title, created})
    }

    // Find titles with multiple Reddit posts
    const duplicates: Array<{
      title: string
      posts: Array<{
        id: string
        title: string
        isKnown: boolean
        created: number
      }>
    }> = []
    for (const [_norm, posts] of titleToRedditPosts) {
      if (posts.length > 1) {
        // Sort by creation time, oldest first
        posts.sort((a, b) => a.created - b.created)
        duplicates.push({
          title: posts[0]!.title,
          posts: posts.map(p => ({
            ...p,
            isKnown:
              knownRedditIds.has(`t3_${p.id}`) || knownRedditIds.has(p.id),
          })),
        })
      }
    }

    // Also find Reddit posts not in storage at all (phantom posts)
    const phantoms: Array<{id: string; title: string; created: number}> = []
    for (const [, posts] of titleToRedditPosts) {
      for (const p of posts) {
        if (!knownRedditIds.has(`t3_${p.id}`) && !knownRedditIds.has(p.id)) {
          phantoms.push(p)
        }
      }
    }

    console.log(
      `[ScanRedditDuplicates] Found ${duplicates.length} duplicate title(s), ${phantoms.length} phantom post(s) for "${showTitle}"`,
    )
    writeJson(
      200,
      {
        success: true as const,
        duplicates,
        phantoms,
        totalRedditPosts: [...titleToRedditPosts.values()].flat().length,
      },
      rspMsg,
    )
  } catch (err) {
    const msg = `Scan Reddit duplicates failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/schedule/delete-reddit-duplicates — delete duplicate Reddit
 *  posts found by the scanner, keeping the oldest post for each episode. */
export async function handleDeleteRedditDuplicates(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{postIds: string[]}>(reqMsg)
    if (
      !body.postIds ||
      !Array.isArray(body.postIds) ||
      body.postIds.length === 0
    ) {
      writeJson(400, {error: 'Missing postIds array', status: 400}, rspMsg)
      return
    }
    let deleted = 0
    for (const postId of body.postIds) {
      try {
        await redditPostService.deletePost(postId)
        deleted++
        console.log(`[DeleteRedditDuplicates] Deleted Reddit post ${postId}`)
      } catch (err) {
        console.warn(
          `[DeleteRedditDuplicates] Failed to delete ${postId}:`,
          err,
        )
      }
    }
    writeJson(200, {success: true as const, deleted}, rspMsg)
  } catch (err) {
    const msg = `Delete Reddit duplicates failed: ${err instanceof Error ? err.message : String(err)}`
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
      /** Optional picture URL to embed at the top of the post on save. */
      imageUrl?: string
      /** Optional file-picker upload (base64 data URL) — wins over imageUrl. */
      imageData?: string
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

    // Recover every image the live post still carries from Reddit's markdown
    // serialization (captioned `![…](…)` lines, bare Reddit-hosted lines) and
    // strip them from the body text — including dead `*Processing img …*`
    // markers. Re-submitting those lines as plain text instead of image
    // elements orphans the media: Reddit garbage-collects it and the post
    // renders a "probably deleted" placeholder.
    const recovered = extractEmbeddedImages(body.newBody)
    const newBody = recovered.body.trim()
    const images: {
      url?: string
      mediaId?: string
      caption?: string
      fresh?: boolean
    }[] = [...recovered.images]

    // Artwork lost entirely (its figure/media didn't survive the round-trip)
    // — re-resolve it from the episode/show so the edit repairs the broken
    // "Episode Artwork" placeholder instead of leaving it deleted.
    if (!images.some(img => img.caption === 'Episode Artwork')) {
      const artworkUrl = await scheduleService.resolveArtworkForPost(post)
      if (artworkUrl) {
        images.unshift({url: artworkUrl, caption: 'Episode Artwork'})
      }
    }

    // Optional new picture: upload to Reddit's CDN and embed via rich text.
    const imageUrl = body.imageUrl?.trim()
    const imageData = body.imageData?.trim()
    if (imageUrl || imageData) {
      const uploaded = imageData
        ? await new ImageUploadService(storage).uploadFromDataUrl(imageData)
        : await new ImageUploadService(storage).uploadIfExternal(imageUrl)
      if (
        !uploaded ||
        (!uploaded.includes('redd.it') && !uploaded.includes('redditmedia.com'))
      ) {
        writeJson(
          422,
          {
            error: imageData
              ? 'The image could not be uploaded to Reddit. Please try a different file.'
              : 'The picture could not be uploaded to Reddit. Check the image URL (it must be a publicly reachable image) and try again.',
            status: 422,
          },
          rspMsg,
        )
        return
      }
      // Just uploaded in this request — registry-valid, embed as-is.
      images.push({url: uploaded, fresh: true})
    }

    await redditPostService.editPost(
      post.redditPostId,
      newBody,
      body.newTitle,
      images.length > 0 ? images : undefined,
    )
    console.log(
      `[Schedule] Edited post: scheduledPostId="${body.postId}" ` +
        `redditPostId="${post.redditPostId}" images=${images?.length ?? 0}`,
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
/**
 * POST /api/v1/schedule/manage-posts
 * Search Reddit for all bot posts across all tracked subreddits,
 * compare with storage, and return orphaned Reddit posts.
 */
export async function handleManagePosts(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const trackedIds = await storage.hkeys('tracked:all')
    const subreddits = new Set<string>()
    const postRepo = new PostRepository(storage)
    const botLower = 'episodescheduler'

    // Build maps: redditPostId -> storage info, hubPostId -> show info
    const storageByRedditId = new Map<
      string,
      {status: string; episodeId: string; trackedShowId: string}
    >()
    const hubIds = new Map<
      string,
      {trackedShowId: string; showTitle: string; subreddit: string}
    >()
    const showTitles = new Map<string, string>()
    const showSubreddits = new Map<string, string>()

    for (const id of trackedIds) {
      const raw = await storage.get(`tracked:${id}`)
      if (!raw) continue
      const tracked = JSON.parse(raw) as TrackedShow
      subreddits.add(tracked.subreddit)
      showTitles.set(id, tracked.show.title)
      showSubreddits.set(id, tracked.subreddit)
      if (tracked.hubPostId) {
        const hId = tracked.hubPostId
          .replace(/^t3_t3_/, '')
          .replace(/^t3_/, '')
          .toLowerCase()
        hubIds.set(hId, {
          trackedShowId: id,
          showTitle: tracked.show.title,
          subreddit: tracked.subreddit,
        })
        hubIds.set(`t3_${hId}`, {
          trackedShowId: id,
          showTitle: tracked.show.title,
          subreddit: tracked.subreddit,
        })
      }
      const posts = await postRepo.getByTrackedShowId(id)
      for (const p of posts) {
        if (p.redditPostId) {
          const rid = p.redditPostId
            .replace(/^t3_t3_/, '')
            .replace(/^t3_/, '')
            .toLowerCase()
          storageByRedditId.set(rid, {
            status: p.status,
            episodeId: p.episodeId,
            trackedShowId: id,
          })
          storageByRedditId.set(`t3_${rid}`, {
            status: p.status,
            episodeId: p.episodeId,
            trackedShowId: id,
          })
        }
      }
    }

    type PostInfo = {
      redditPostId: string
      title: string
      subreddit: string
      author: string
      score: number
      numComments: number
      created: number
      removedByModerator: boolean
      removedByReddit: boolean
      storageStatus: 'linked' | 'orphan'
      showTitle: string
      isHub: boolean
    }
    const allPosts: PostInfo[] = []
    const seenIds = new Set<string>()

    for (const subName of subreddits) {
      try {
        const subreddit = await reddit.getSubredditByName(subName)
        const queries = ['title:"Episode Discussion"', 'title:"Discussion Hub"']
        for (const query of queries) {
          const results = await (subreddit as any).searchPosts({
            query,
            sort: 'new',
            limit: 100,
          })
          for await (const post of results) {
            const postId: string = (post as any).id ?? ''
            const cleanId = postId
              .replace(/^t3_t3_/, '')
              .replace(/^t3_/, '')
              .toLowerCase()
            if (seenIds.has(cleanId)) continue
            seenIds.add(cleanId)

            const title: string = (post as any).title ?? ''
            const author: string = (post as any).authorName ?? ''
            const score: number = (post as any).score ?? 0
            const numComments: number = (post as any).numComments ?? 0
            const created: number =
              (post as any).created_utc ?? (post as any).created ?? 0
            const removedByMod: boolean =
              (post as any).removedByModerator ?? false
            const removedByReddit: boolean =
              (post as any).removedByReddit ?? false
            const isHub = title.includes('Discussion Hub')

            // Skip posts not authored by the bot
            if (botLower && author.toLowerCase() !== botLower) continue

            // Determine storage status
            const inStorage = storageByRedditId.has(cleanId)
            const isLinkedHub = hubIds.has(cleanId)
            const storageStatus: 'linked' | 'orphan' =
              inStorage || isLinkedHub ? 'linked' : 'orphan'

            // Determine show title
            let showTitle = ''
            if (inStorage) {
              const info = storageByRedditId.get(cleanId)
              showTitle = info ? (showTitles.get(info.trackedShowId) ?? '') : ''
            } else if (isLinkedHub) {
              const info = hubIds.get(cleanId)
              showTitle = info?.showTitle ?? ''
            } else {
              // Try to extract from title
              const match = title.match(/^([^|]+?)(?:\s*\|)/)
              showTitle = match?.[1]?.trim() ?? ''
            }

            allPosts.push({
              redditPostId: `t3_${cleanId}`,
              title,
              subreddit: subName,
              author,
              score,
              numComments,
              created,
              removedByModerator: removedByMod,
              removedByReddit: removedByReddit,
              storageStatus,
              showTitle,
              isHub,
            })
          }
        }
      } catch (err) {
        console.warn(`[ManagePosts] Failed to search r/${subName}:`, err)
      }
    }

    // Phase 2: Fetch all known stored post IDs directly via getPostById()
    // to catch posts removed by mods (Reddit search won't return these).
    const allKnownIds = new Set<string>()
    for (const id of trackedIds) {
      const raw = await storage.get(`tracked:${id}`)
      if (!raw) continue
      const tracked = JSON.parse(raw) as TrackedShow
      if (tracked.hubPostId) {
        const rid = tracked.hubPostId.replace(/^t3_/, '')
        allKnownIds.add(rid)
      }
      if (tracked.hubPostHistory) {
        for (const hid of tracked.hubPostHistory)
          allKnownIds.add(hid.replace(/^t3_/, ''))
      }
      const posts = await postRepo.getByTrackedShowId(id)
      for (const p of posts) {
        if (p.redditPostId) allKnownIds.add(p.redditPostId.replace(/^t3_/, ''))
      }
    }
    // Also collect from storageByRedditId and hubIds maps
    for (const [k] of storageByRedditId) allKnownIds.add(k.replace(/^t3_/, ''))
    for (const [k] of hubIds) allKnownIds.add(k.replace(/^t3_/, ''))

    for (const rid of allKnownIds) {
      if (seenIds.has(rid)) continue
      seenIds.add(rid)
      try {
        const post = await reddit.getPostById(`t3_${rid}`)
        if (!post) continue
        const title: string = (post as any).title ?? ''
        const author: string = (post as any).authorName ?? ''
        if (botLower && author.toLowerCase() !== botLower) continue
        const score: number = (post as any).score ?? 0
        const numComments: number = (post as any).numComments ?? 0
        const created: number =
          (post as any).created_utc ?? (post as any).created ?? 0
        const removedByMod: boolean = (post as any).removedByModerator ?? false
        const removedByReddit: boolean = (post as any).removedByReddit ?? false
        const isHub = title.includes('Discussion Hub')
        const subName: string = (post as any).subredditName ?? ''
        const inStorage = storageByRedditId.has(rid)
        const isLinkedHub = hubIds.has(rid)
        const storageStatus: 'linked' | 'orphan' =
          inStorage || isLinkedHub ? 'linked' : 'orphan'
        let showTitle = ''
        if (inStorage) {
          const info = storageByRedditId.get(rid)
          showTitle = info ? (showTitles.get(info.trackedShowId) ?? '') : ''
        } else if (isLinkedHub) {
          const info = hubIds.get(rid)
          showTitle = info?.showTitle ?? ''
        } else {
          const match = title.match(/^([^|]+?)(?:\s*\|)/)
          showTitle = match?.[1]?.trim() ?? ''
        }
        allPosts.push({
          redditPostId: `t3_${rid}`,
          title,
          subreddit: subName,
          author,
          score,
          numComments,
          created,
          removedByModerator: removedByMod,
          removedByReddit: removedByReddit,
          storageStatus,
          showTitle,
          isHub,
        })
      } catch {
        // Post deleted or inaccessible
      }
    }

    // Sort: orphans first, then by score desc
    allPosts.sort((a, b) => {
      if (a.storageStatus !== b.storageStatus)
        return a.storageStatus === 'orphan' ? -1 : 1
      return b.score - a.score
    })

    writeJson(
      200,
      {
        success: true as const,
        posts: allPosts,
        stats: {
          total: allPosts.length,
          linked: allPosts.filter(p => p.storageStatus === 'linked').length,
          orphaned: allPosts.filter(p => p.storageStatus === 'orphan').length,
        },
      },
      rspMsg,
    )
  } catch (err) {
    const msg = `Manage posts failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/**
 * POST /api/v1/schedule/delete-reddit-post — delete a Reddit post by its Reddit ID
 * (no storage record required). Used for cleaning up orphaned posts.
 */
export async function handleDeleteRedditPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{redditPostId: string}>(reqMsg)
    if (!body.redditPostId) {
      writeJson(400, {error: 'Missing redditPostId', status: 400}, rspMsg)
      return
    }
    await redditPostService.deletePost(body.redditPostId)
    console.log(`[ManagePosts] Deleted orphaned post ${body.redditPostId}`)
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Delete failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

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
