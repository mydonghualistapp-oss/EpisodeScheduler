import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit} from '@devvit/web/server'
import type {
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from '@devvit/web/shared'
import {
  Endpoint,
  EndpointMethod,
  TEST_SUBREDDIT,
  type ErrorRsp,
  type PublicCountdownItem,
} from '../shared/api.ts'
import {decodeHtmlEntities} from '../shared/utils/decodeHtmlEntities.ts'
import {
  handleCleanDuplicates,
  handleClearAllFailedPosts,
  handleClearFailedPosts,
  handleDeletePost,
  handleDeleteRedditPost,
  handleEditPost,
  handleGetPostContent,
  handleGetSchedule,
  handleManagePosts,
  handlePostNow,
  handleReconcile,
  handleRepostPost,
  handleRetryPost,
  handleTriggerSchedule,
  requireModerator,
} from './api/v1/schedule.ts'
import {handleGetEpisodeStats} from './api/v1/stats.ts'
import {
  handleGetFlairs,
  handleGetSettings,
  handleUpdateSettings,
} from './api/v1/settings.ts'
import {
  ensureProvidersInitialized,
  handleDeleteHubPost,
  handleDeleteShow,
  handleEditHubPost,
  handleGetHubContent,
  handleGetSeasons,
  handleGetShowSettings,
  handleGetSubreddit,
  handleGetTrackedEpisodes,
  handleGetUpcomingEpisode,
  handleListTracked,
  handleSearchShows,
  handleSetComplete,
  handleSyncShow,
  handleTrackShow,
  handleUntrackShow,
  handleUpdateShowSettings,
} from './api/v1/shows.ts'
import {registerNotificationHandlers} from './events/handlers/NotificationHandler.ts'
import {SchedulerJob} from './jobs/SchedulerJob.ts'
import {
  indexLatestPosts,
  PostRepository,
} from './repositories/PostRepository.ts'
import {RedditPostService} from './services/reddit/RedditPostService.ts'
import {StorageService} from './services/storage/StorageService.ts'
import {LogService, patchConsole} from './services/LogService.ts'
import {devTelemetry} from './services/telemetry/DevTelemetry.ts'
import {generateRequestId, writeJson as writeJsonUtil} from './utils/httpUtils.ts'
import {rateLimitMiddleware} from './utils/rateLimit.ts'
import {handleDevCleanup} from './workers/DevCleanupAction.ts'
import {EpisodeRepository} from './repositories/EpisodeRepository.ts'

type AnyRsp = UiResponse | TriggerResponse | ErrorRsp

let schedulerStarted = false
const storage = new StorageService()
const scheduler = new SchedulerJob(storage)

async function startSchedulerOnce(): Promise<void> {
  if (schedulerStarted) return
  schedulerStarted = true

  // Patch console to persist important log lines to Redis.
  patchConsole(storage)

  // Route scheduler events (post failures, schedule changes, provider
  // outages) to moderator notifications via modmail. Idempotent.
  registerNotificationHandlers()

  try {
    scheduler.connectRedditPostService(new RedditPostService())
    const ids = await storage.hkeys('tracked:all')
    if (ids.length === 0) {
      console.log('[Scheduler] No tracked shows yet — tick idle')
      await scheduler.start()
      return
    }
    console.log('[Scheduler] Starting...')
    devTelemetry.setSchedulerState({running: true})
    await scheduler.start()
  } catch (err) {
    console.error('[Scheduler] Failed to start:', err)
  }
}

// ── Rate limiters for expensive endpoints ──────────────
const searchRateLimit = rateLimitMiddleware({name: 'search', limit: 20, windowSeconds: 60})
const syncAllRateLimit = rateLimitMiddleware({name: 'sync-all', limit: 5, windowSeconds: 300})
const trackRateLimit = rateLimitMiddleware({name: 'track', limit: 10, windowSeconds: 60})

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    // Initialize providers on first request — Devvit Global Secrets
    // (settings.get()) are only available inside an HTTP handler context.
    await ensureProvidersInitialized()

    // Start the background scheduler lazily on the first request —
    // Redis requires a Devvit context, which is only available inside
    // an HTTP handler, not at module load time.
    await startSchedulerOnce()
    const reqId = generateRequestId()
    console.log(`[req:${reqId}] ${reqMsg.method ?? 'GET'} ${(reqMsg.url ?? '').split('?')[0]}`)
    await route(reqMsg, rspMsg, reqId)
  } catch (err) {
    const msg = `server error; ${err instanceof Error ? err.stack : err}`
    console.error(msg)
    writeJson<ErrorRsp>(500, {error: msg, status: 500}, rspMsg)
  }
}

async function route(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
  reqId?: string,
): Promise<void> {
  const reqUrl = reqMsg.url ?? ''
  const pathOnly = reqUrl.split('?')[0] ?? ''
  const endpoint = pathOnly.slice(1) as Endpoint
  const method = EndpointMethod[endpoint]

  // The webview control surface (every /api/v1/* endpoint) is only meant for
  // subreddit moderators. Because the dashboard lives in a public custom
  // post, regular users can open it too — so gate the entire API here to
  // stop non-mods from reading tracked shows/schedules/settings or firing
  // destructive actions. Platform-triggered /internal/* endpoints (menu,
  // app install) are exempt: they're invoked by Devvit, not fetched by the
  // webview, and the menu item is already moderator-only.
  //
  // The only exceptions are /api/public/* endpoints — a deliberate, minimal
  // whitelist that serves safe read-only data (next-episode countdowns and
  // the caller's own mod status) so the public dashboard post can show
  // non-mods something useful without exposing any management data.
  const isPublicPath = pathOnly.startsWith('/api/public/')
  if (pathOnly.startsWith('/api/') && !isPublicPath) {
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return
  }

  // Custom API endpoints that handle their own response writing
  if (endpoint === Endpoint.SearchShows) {
    const rl = searchRateLimit(reqUrl, reqMsg.headers)
    if (!rl.allowed) {
      writeJson(429, {error: `Rate limited — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`, status: 429}, rspMsg)
      return
    }
    await handleSearchShows(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.TrackShow) {
    const rl = trackRateLimit(reqUrl, reqMsg.headers)
    if (!rl.allowed) {
      writeJson(429, {error: `Rate limited — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`, status: 429}, rspMsg)
      return
    }
    await handleTrackShow(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.ListTracked) {
    await handleListTracked(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.UntrackShow) {
    await handleUntrackShow(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.DeleteShow) {
    await handleDeleteShow(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.Seasons) {
    await handleGetSeasons(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/subreddit — returns the current installed subreddit name
  if (pathOnly === '/api/v1/subreddit') {
    await handleGetSubreddit(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/shows/upcoming-episode?showId=...&season=...
  if (pathOnly === '/api/v1/shows/upcoming-episode') {
    await handleGetUpcomingEpisode(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/shows/episodes?trackedId=...
  if (pathOnly === '/api/v1/shows/episodes') {
    await handleGetTrackedEpisodes(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/shows/sync
  if (pathOnly === '/api/v1/shows/sync') {
    await handleSyncShow(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/shows/set-complete — mark a tracked show as complete or active
  if (pathOnly === '/api/v1/shows/set-complete') {
    await handleSetComplete(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/shows/export — export all tracked data as JSON
  if (pathOnly === '/api/v1/shows/export') {
    const {handleExportData} = await import('./api/v1/shows.ts')
    await handleExportData(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/shows/import — import data from a previous export
  if (pathOnly === '/api/v1/shows/import') {
    const {handleImportData} = await import('./api/v1/shows.ts')
    await handleImportData(reqMsg, rspMsg)
    return
  }

  // GET/POST /api/v1/shows/settings — read or update tracked show config
  if (pathOnly === '/api/v1/shows/settings') {
    if (reqMsg.method === 'POST') {
      await handleUpdateShowSettings(reqMsg, rspMsg)
    } else {
      await handleGetShowSettings(reqMsg, rspMsg)
    }
    return
  }

  // GET /api/v1/shows/hub-content?trackedId=... — hub post content for the editor
  if (endpoint === Endpoint.HubContent) {
    await handleGetHubContent(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/shows/hub-edit — edit the Discussion Hub post body in place
  if (endpoint === Endpoint.HubEdit) {
    await handleEditHubPost(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/shows/hub-delete — delete the Discussion Hub post
  if (endpoint === Endpoint.HubDelete) {
    await handleDeleteHubPost(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.GetSchedule) {
    await handleGetSchedule(reqMsg, rspMsg)
    return
  }
  if (endpoint === Endpoint.TriggerSchedule) {
    await handleTriggerSchedule(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/retry — retry a failed post
  if (pathOnly === '/api/v1/schedule/retry') {
    await handleRetryPost(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/post-now — immediately post an episode thread
  if (pathOnly === '/api/v1/schedule/post-now') {
    await handlePostNow(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/repost — re-post an episode whose Reddit post was deleted
  if (pathOnly === '/api/v1/schedule/repost') {
    await handleRepostPost(reqMsg, rspMsg)
    return
  }
  // POST /api/v1/schedule/reconcile — fix storage to match Reddit reality
  if (pathOnly === '/api/v1/schedule/reconcile') {
    await handleReconcile(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/clear-failed — clear stuck failed posts (and
  // optionally wipe + re-sync the show's episode data)
  if (pathOnly === '/api/v1/schedule/clear-failed') {
    await handleClearFailedPosts(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/clear-all-failed — delete ALL failed/retrying
  // posts globally (including orphaned ones from untracked shows)
  if (pathOnly === '/api/v1/schedule/clear-all-failed') {
    await handleClearAllFailedPosts(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/delete — delete a Reddit post
  if (pathOnly === '/api/v1/schedule/delete') {
    await handleDeletePost(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/manage-posts — search Reddit for orphaned bot posts
  if (pathOnly === '/api/v1/schedule/manage-posts') {
    await handleManagePosts(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/delete-reddit-post — delete a Reddit post by Reddit ID
  if (pathOnly === '/api/v1/schedule/delete-reddit-post') {
    await handleDeleteRedditPost(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/clean-duplicates — remove duplicate posts for an episode
  if (pathOnly === '/api/v1/schedule/clean-duplicates') {
    await handleCleanDuplicates(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/schedule/edit — edit a Reddit post body/title
  if (pathOnly === '/api/v1/schedule/edit') {
    await handleEditPost(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/schedule/post-content?postId=... — fetch current Reddit post
  // title/body for the edit dialog
  if (pathOnly === '/api/v1/schedule/post-content') {
    await handleGetPostContent(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/stats/episode-stats?trackedId=...&season=... — engagement stats
  if (pathOnly === '/api/v1/stats/episode-stats') {
    await handleGetEpisodeStats(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/sync-all — trigger full provider sync for all shows
  if (endpoint === Endpoint.SyncAll) {
    const rl = syncAllRateLimit(reqUrl, reqMsg.headers)
    if (!rl.allowed) {
      writeJson(429, {error: `Rate limited — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`, status: 429}, rspMsg)
      return
    }
    await handleSyncAll(rspMsg)
    return
  }

  // GET /api/v1/sync-status — get last sync timestamp and count
  if (endpoint === Endpoint.SyncStatus) {
    await handleSyncStatus(rspMsg)
    return
  }

  // GET /api/v1/dashboard — moderator dashboard summary
  if (endpoint === Endpoint.DashboardSummary) {
    await handleDashboardSummary(rspMsg)
    return
  }

  // GET /api/v1/nextepisode — next upcoming episode countdown data
  if (pathOnly === '/api/v1/nextepisode') {
    await handleNextEpisode(rspMsg)
    return
  }

  // GET /api/v1/countdowns — all tracked shows with their next episode countdown data
  if (pathOnly === '/api/v1/countdowns') {
    await handleCountdowns(rspMsg)
    return
  }

  // Public (no auth) — next-episode countdowns, safe to show non-mods on the
  // public dashboard post. Same handler as /api/v1/countdowns: the payload is
  // deliberately limited to publicly-known schedule info.
  if (pathOnly === '/api/public/countdowns') {
    await handleCountdowns(rspMsg)
    return
  }

  // GET /api/v1/logs — persistent log viewer (mod-only)
  if (pathOnly === '/api/v1/logs') {
    await handleGetLogs(reqMsg, rspMsg)
    return
  }

  // POST /api/v1/logs/clear — clear all logs (mod-only)
  if (reqMsg.method === 'POST' && pathOnly === '/api/v1/logs/clear') {
    await handleClearLogs(rspMsg)
    return
  }

  // Public (no auth) — session info so the webview shell knows whether to
  // render the full dashboard or the mod-only locked view.
  if (pathOnly === '/api/public/session') {
    await handlePublicSession(rspMsg)
    return
  }

  if (endpoint === Endpoint.Settings) {
    // Route based on actual HTTP method (not the static EndpointMethod map,
    // which only declares GET for the Settings endpoint).
    const httpMethod = (reqMsg.method ?? 'GET').toUpperCase()
    if (httpMethod === 'POST') {
      await handleUpdateSettings(reqMsg, rspMsg)
    } else {
      await handleGetSettings(reqMsg, rspMsg)
    }
    return
  }
  // GET /api/v1/flairs — returns the subreddit's link flair templates
  if (pathOnly === '/api/v1/flairs') {
    await handleGetFlairs(reqMsg, rspMsg)
    return
  }

  // GET /api/v1/image?url=... — proxy external images through Devvit server
  // to bypass CSP restrictions on img-src.
  if (pathOnly === '/api/v1/image') {
    await handleImageProxy(reqMsg, rspMsg)
    return
  }

  // TEMPORARY — Dev-only cleanup endpoint for playtest post deletion.
  // Only permitted in the test subreddit (or local dev where subreddit is empty).
  if (pathOnly === '/api/v1/dev/cleanup') {
    try {
      const subreddit = await reddit.getCurrentSubreddit().catch(() => null)
      const subName = subreddit?.name ?? ''
      if (subName && subName !== TEST_SUBREDDIT) {
        writeJson(403, {error: 'Dev cleanup is only available in r/' + TEST_SUBREDDIT, status: 403}, rspMsg)
        return
      }
    } catch { /* proceed in dev */ }
    await handleDevCleanup(reqMsg, rspMsg)
    return
  }

  let rsp: AnyRsp
  if (method !== reqMsg.method) {
    rsp = {error: 'not found', status: 404}
  } else {
    switch (endpoint) {
      case Endpoint.OnMenuNewPost:
        rsp = await routeMenuNewPost()
        break
      case Endpoint.OnAppInstall:
        rsp = await routeAppInstall()
        break
      case Endpoint.ScheduleTick:
        rsp = await routeScheduleTick()
        break
      case Endpoint.EpisodeScheduleTick:
        rsp = await routeEpisodeScheduleTick()
        break
      case Endpoint.PublicCountdowns:
      case Endpoint.PublicSession:
        // Public endpoints are routed by path above and never reach here —
        // the cases exist so the exhaustive `satisfies never` stays sound.
        rsp = {error: 'not found', status: 404}
        break
      default:
        endpoint satisfies never
        rsp = {error: 'not found', status: 404}
        break
    }
  }

  writeJson<PartialJsonValue>('status' in rsp ? rsp.status : 200, rsp, rspMsg)
}

/** POST /api/v1/sync-all — trigger full provider sync across all tracked shows. */
async function handleSyncAll(rspMsg: ServerResponse): Promise<void> {
  try {
    await scheduler.runSync()
    const rsp = {success: true as const, showsSynced: scheduler.lastSyncCount}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Sync-all failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/v1/sync-status — return last sync time and count for the dashboard. */
async function handleSyncStatus(rspMsg: ServerResponse): Promise<void> {
  const data = {
    success: true as const,
    data: {
      lastSyncAt: scheduler.lastSyncAt?.toISOString() ?? null,
      lastSyncCount: scheduler.lastSyncCount,
      lastSyncError: scheduler.lastSyncError,
    },
  }
  writeJson(200, data, rspMsg)
}

/** GET /api/v1/dashboard — moderator dashboard summary with upcoming, published,
 *  and failed post counts plus sync status. */
async function handleDashboardSummary(rspMsg: ServerResponse): Promise<void> {
  try {
    const postRepo = new PostRepository(storage)

    const [scheduled, pending, posted, failed, retrying] = await Promise.all([
      postRepo.getByStatus('scheduled'),
      postRepo.getByStatus('pending'),
      postRepo.getByStatus('posted'),
      postRepo.getByStatus('failed'),
      postRepo.getByStatus('retrying'),
    ])

    // Merge pending + scheduled for the "Upcoming" count, deduplicating by
    // id in case a post transitioned and appears in both status indexes.
    const seen = new Set<string>()
    const upcoming = [...scheduled, ...pending]
      .filter(p => {
        if (seen.has(p.id)) return false
        seen.add(p.id)
        return true
      })
      .sort(
        (a, b) =>
          new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
      )

    const data = {
      success: true as const,
      data: {
        upcomingCount: upcoming.length,
        upcoming: upcoming.slice(0, 10).map(p => ({
          id: p.id,
          title: p.title,
          scheduledAt: p.scheduledAt,
          trackedShowId: p.trackedShowId,
          subreddit: p.subreddit,
        })),
        publishedCount: posted.length,
        failedCount: failed.length + retrying.length,
        failedPosts: [...failed, ...retrying].slice(0, 10).map(p => ({
          id: p.id,
          title: p.title,
          error: p.errorMessage ?? 'Unknown error',
          retryCount: p.retryCount,
          scheduledAt: p.scheduledAt,
          trackedShowId: p.trackedShowId,
        })),
        syncStatus: {
          lastSyncAt: scheduler.lastSyncAt?.toISOString() ?? null,
          lastSyncCount: scheduler.lastSyncCount,
          lastSyncError: scheduler.lastSyncError,
        },
        redditHealth: await (await import('./services/reddit/RedditHealth.ts')).getRedditHealth(),
        trackedShowsCount: (await storage.hkeys('tracked:all')).length,
      },
    }
    writeJson(200, data, rspMsg)
  } catch (err) {
    const msg = `Dashboard summary failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/v1/nextepisode — returns the earliest upcoming episode across all tracked shows. */
async function handleNextEpisode(rspMsg: ServerResponse): Promise<void> {
  try {
    const ids = await storage.hkeys('tracked:all')
    if (ids.length === 0) {
      writeJson(200, {success: true, data: null}, rspMsg)
      return
    }

    const raw = await storage.mget(ids.map(id => `tracked:${id}`))
    const shows = raw
      .filter((r): r is string => r !== null)
      .map(r => JSON.parse(r))

    let best: {
      showTitle: string
      episodeTitle: string
      seasonNumber: number
      episodeNumber: number
      airDateTimeUtc: string
    } | null = null

    const episodeRepo = new EpisodeRepository(storage)
    for (const tracked of shows) {
      // Skip completed shows — no upcoming episodes.
      if (tracked.isComplete) continue

      const next = await episodeRepo.getNextEpisode(tracked.show.id)
      if (!next) continue

      const airTime = next.airDateTimeUtc
        ? next.airDateTimeUtc
        : next.airDate
          ? new Date(
              next.airTime ? `${next.airDate}T${next.airTime}` : next.airDate,
            ).toISOString()
          : null
      if (!airTime) continue

      if (
        !best ||
        new Date(airTime).getTime() < new Date(best.airDateTimeUtc).getTime()
      ) {
        best = {
          showTitle: decodeHtmlEntities(tracked.show.title),
          episodeTitle: decodeHtmlEntities(next.title),
          seasonNumber: tracked.titleSeason ?? next.seasonNumber,
          episodeNumber: next.episodeNumber,
          airDateTimeUtc: airTime,
        }
      }
    }

    writeJson(200, {success: true, data: best}, rspMsg)
  } catch (err) {
    console.error('[nextepisode] Error:', err)
    writeJson(500, {error: 'Failed to get next episode', status: 500}, rspMsg)
  }
}

/** GET /api/v1/countdowns — returns all tracked shows with their next episode countdown data.
 * Also served at /api/public/countdowns (no auth) so the public dashboard post can show
 * non-mods a live countdown. The payload only contains publicly-known schedule info. */
async function handleCountdowns(rspMsg: ServerResponse): Promise<void> {
  try {
    const ids = await storage.hkeys('tracked:all')
    if (ids.length === 0) {
      writeJson(200, {success: true, data: []}, rspMsg)
      return
    }

    const raw = await storage.mget(ids.map(id => `tracked:${id}`))
    const shows = raw
      .filter((r): r is string => r !== null)
      .map(r => JSON.parse(r))

    const results: PublicCountdownItem[] = []
    const postRepo = new PostRepository(storage)
    const episodeRepo = new EpisodeRepository(storage)

    for (const tracked of shows) {
      // Skip completed shows — no upcoming episodes.
      if (tracked.isComplete) continue

      const next = await episodeRepo.getNextEpisode(tracked.show.id)
      if (!next) continue

      const airTime = next.airDateTimeUtc
        ? next.airDateTimeUtc
        : next.airDate
          ? new Date(
              next.airTime ? `${next.airDate}T${next.airTime}` : next.airDate,
            ).toISOString()
          : null
      if (!airTime) continue

      // The countdown reflects when the discussion POST goes live, not just
      // when the episode airs: air time minus the per-show SIGNED offset.
      // Positive = post before airing (30 → 30 min before), negative = post
      // after airing (-180 → 3 hours after), 0 = at air time. The subtraction
      // handles both signs naturally.
      const postLeadMinutes = tracked.postLeadTimeMinutes || 0
      const postAtUtc = new Date(
        new Date(airTime).getTime() - postLeadMinutes * 60_000,
      ).toISOString()

      // Cross-reference the ACTUAL post record so the countdown never claims a
      // thread is live before it exists: 'posted' is the only truthful "live".
      // A post that is scheduled/due/pending/failed must surface as such, not
      // as live (forecast time may have passed while the thread doesn't exist
      // yet due to tick lag, a stuck 'posting' state, or a failed submit).
      const trackedPosts = await postRepo.getByTrackedShowId(tracked.id)
      const latestPost = indexLatestPosts(trackedPosts).get(next.id)

      results.push({
        showTitle: decodeHtmlEntities(tracked.show.title),
        showYear: tracked.show.year || 0,
        network: tracked.show.network || '',
        type: tracked.show.type || tracked.show.source || '',
        seasonNumber: tracked.titleSeason ?? next.seasonNumber,
        episodeNumber: next.episodeNumber,
        episodeTitle: decodeHtmlEntities(next.title),
        airDateTimeUtc: airTime,
        postAtUtc,
        postLeadMinutes,
        postStatus: latestPost?.status ?? null,
        postScheduledAt: latestPost?.scheduledAt,
      })
    }

    results.sort(
      (a, b) =>
        new Date(a.airDateTimeUtc).getTime() -
        new Date(b.airDateTimeUtc).getTime(),
    )
    writeJson(200, {success: true, data: results}, rspMsg)
  } catch (err) {
    console.error('[countdowns] Error:', err)
    writeJson(500, {error: 'Failed to get countdowns', status: 500}, rspMsg)
  }
}

/** GET /api/v1/logs — persistent log viewer.
 *  Query params: level=info|warn|error|debug, component=string, limit=number, since=ISO
 */
async function handleGetLogs(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const level = url.searchParams.get('level') as
      | 'info'
      | 'warn'
      | 'error'
      | 'debug'
      | null
    const component = url.searchParams.get('component')
    const limit = Number(url.searchParams.get('limit')) || 200
    const since = url.searchParams.get('since')

    const logService = new LogService(storage)
    const entries = await logService.getRecent({
      level: level ?? undefined,
      component: component ?? undefined,
      limit: Math.min(limit, 500),
      since: since ?? undefined,
    })

    const payload = {success: true as const, data: entries} as unknown as Parameters<typeof writeJson>[1]
    writeJson(200, payload, rspMsg)
  } catch (err) {
    const msg = `Log fetch failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/logs/clear — clear all log entries. */
async function handleClearLogs(rspMsg: ServerResponse): Promise<void> {
  try {
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const logService = new LogService(storage)
    await logService.clear()
    writeJson(200, {success: true}, rspMsg)
  } catch (err) {
    const msg = `Log clear failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/public/session — returns whether the caller is a moderator of the
 *  installed subreddit. Safe for public use: it only tells the caller their
 *  own status, and the server independently enforces moderator auth on every
 *  gated endpoint. */
async function handlePublicSession(rspMsg: ServerResponse): Promise<void> {
  let isModerator = false
  let subreddit = ''
  try {
    const username = await reddit.getCurrentUsername()
    if (username) {
      const sr = await reddit.getCurrentSubreddit()
      subreddit = sr.name ?? ''
      const mods = await sr.getModerators({limit: 1000}).all()
      isModerator = mods.some(m => m.username === username)
    }
  } catch (err) {
    // Dev environment or unauthenticated — degrade instead of erroring so the
    // webview shell still renders (locked view; server still gates everything).
    console.warn(
      '[public/session] getCurrentSubreddit failed (expected in dev):',
      err,
    )
  }
  writeJson(200, {success: true, isModerator, subreddit}, rspMsg)
}

async function handleImageProxy(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(
    reqMsg.url ?? '',
    `http://${reqMsg.headers.host ?? 'localhost'}`,
  )
  const targetUrl = url.searchParams.get('url')

  // Only allow proxy for approved external image domains, plus Reddit CDN
  // URLs (i.redd.it, preview.redd.it) as a fallback in case ImageUploadService
  // couldn't upload and returned the original external URL.
  //
  // SECURITY: Use hostname-based allowlist (not startsWith on full URL) to
  // prevent SSRF bypasses like "https://static.tvmaze.com.evil.com/".
  const ALLOWED_HOSTS = [
    'static.tvmaze.com',
    'img.animeschedule.net',
    'simkl.in',
    'i.redd.it',
    'preview.redd.it',
  ]
  let isAllowed = false
  try {
    if (targetUrl) {
      const parsed = new URL(targetUrl)
      if (parsed.protocol === 'https:') {
        isAllowed = ALLOWED_HOSTS.some(
          h => parsed.hostname === h || parsed.hostname.endsWith('.' + h),
        )
      }
    }
  } catch { /* invalid URL — rejected */ }

  if (!isAllowed) {
    console.warn(`[image-proxy] Rejected: ${targetUrl ?? '(no url)'}`)
    rspMsg.writeHead(400, {'Content-Type': 'text/plain'})
    rspMsg.end('Invalid or unsupported image URL')
    return
  }

  try {
    console.log(`[image-proxy] Fetching: ${targetUrl}`)
    const resp = await fetch(targetUrl!, {signal: AbortSignal.timeout(10_000)})
    if (!resp.ok) {
      console.warn(`[image-proxy] Upstream ${resp.status}: ${targetUrl}`)
      rspMsg.writeHead(resp.status, {'Content-Type': 'text/plain'})
      rspMsg.end(`Upstream error ${resp.status}`)
      return
    }

    const contentType = resp.headers.get('content-type') ?? 'image/jpeg'
    const buf = await resp.arrayBuffer()

    rspMsg.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': buf.byteLength,
      'Cache-Control': 'public, max-age=86400', // 1 day cache
    })
    rspMsg.end(new Uint8Array(buf))
  } catch (err) {
    console.error('[image-proxy] Failed to fetch:', targetUrl, err)
    rspMsg.writeHead(502, {'Content-Type': 'text/plain'})
    rspMsg.end('Image proxy error')
  }
}

async function routeMenuNewPost(): Promise<UiResponse> {
  const post = await reddit.submitCustomPost({title: context.appSlug})
  return {
    showToast: {text: `Post ${post.id} created.`, appearance: 'success'},
    navigateTo: post.url,
  }
}

async function routeAppInstall(): Promise<TriggerResponse> {
  await reddit.submitCustomPost({title: context.appSlug})
  // Auto-create "Megathread" and "Event" flair templates if they don't exist
  try {
    const {RedditPostService} = await import('./services/reddit/RedditPostService.ts')
    const rss = new RedditPostService(reddit as any)
    const flairs = await rss.ensureRequiredFlairs(context.subredditName)
    // Persist the IDs into settings so the scheduler can use them
    const {SettingsService} = await import('./services/SettingsService.ts')
    const {StorageService} = await import('./services/storage/StorageService.ts')
    const ss = new SettingsService(new StorageService())
    const update: Record<string, string> = {}
    if (flairs.megathreadId) update.megathreadFlairTemplateId = flairs.megathreadId
    if (flairs.eventId) update.eventFlairTemplateId = flairs.eventId
    if (Object.keys(update).length > 0) {
      await ss.updateSettings(context.subredditName, update)
    }
  } catch (err) {
    console.warn('[Install] Flair auto-create failed:', err)
  }
  return {}
}

/** Internal endpoint: platform‑triggered schedule tick.
 *  Fires every 15 min via the scheduler config in devvit.json.
 *  Runs one full tick so discovery, hub sync, and posting happen reliably.
 */
async function routeScheduleTick(): Promise<TriggerResponse> {
  try {
    await startSchedulerOnce()
    console.log('[ScheduleTick] Platform‑triggered tick executed')
    return {success: true}
  } catch (err) {
    console.error('[ScheduleTick] Failed:', err)
    return {success: false}
  }
}

/** Internal endpoint: Devvit Scheduler cron tick.
 *  Fires every minute via the scheduler config in devvit.json.
 *  Delegates to scheduler.runScheduleTick() which reuses the exact
 *  same processScheduleTick logic as the setInterval-based loop.
 */
async function routeEpisodeScheduleTick(): Promise<{
  success: boolean
  message: string
}> {
  try {
    await startSchedulerOnce()
    const message = await scheduler.runScheduleTick()
    return {success: true, message}
  } catch (err) {
    console.error('[EpisodeScheduleTick] Failed:', err)
    return {success: false, message: 'tick failed'}
  }
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  const len = Buffer.byteLength(body)
  rsp.writeHead(status, {
    'Content-Length': len,
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
