/**
 * API v1 handler for show-related endpoints.
 * Prefix: /api/v1/shows
 *
 * GET  /api/v1/shows/search?q=query — Search for shows
 * POST /api/v1/shows/track — Track a show with season
 * GET  /api/v1/shows/tracked — List tracked shows
 * POST /api/v1/shows/untrack — Stop tracking a show
 * GET  /api/v1/shows/seasons?id=tvmaze-123 — Get seasons for a TVMaze show
 */
import type {IncomingMessage, ServerResponse} from 'node:http'
import {reddit, settings} from '@devvit/web/server'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {
  EpisodeWithStatus,
  ListTrackedShowsRsp,
  ScheduledPostStatusForUI,
  SearchShowsResult,
  SearchShowsRsp,
  SeasonResult,
  TrackedShowItem,
  TrackShowReq,
  TrackShowRsp,
  UntrackShowRsp,
} from '../../../shared/api.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {detectSeasonFromTitle} from '../../../shared/utils/seasonDetection.ts'
import {AniListProvider} from '../../providers/anilist/AniListProvider.ts'
import {AnimeScheduleProvider} from '../../providers/animeschedule/AnimeScheduleProvider.ts'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import {SIMKLProvider} from '../../providers/simkl/SIMKLProvider.ts'
import {TVMazeProvider} from '../../providers/tvmaze/TVMazeProvider.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {
  indexLatestPosts,
  PostRepository,
} from '../../repositories/PostRepository.ts'
import {ImageUploadService} from '../../services/ImageUploadService.ts'
import {
  RedditApiError,
  RedditPostService,
} from '../../services/reddit/RedditPostService.ts'
import {SearchService} from '../../services/SearchService.ts'
import {ScheduleService} from '../../services/schedule/ScheduleService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {EpisodeWorker} from '../../workers/EpisodeWorker.ts'
import {requireModerator} from './schedule.ts'

// Provider registration is async because Devvit Global Secrets
// require settings.get() which is only available at request time.
// Local playtesting falls back to process.env injected by esbuild.
let providersInitialized = false

export async function ensureProvidersInitialized(): Promise<void> {
  if (providersInitialized) return
  providersInitialized = true

  // ── TVMaze (no credentials needed) ───────────────────────
  if (!providerRegistry.getProvider('TVMaze')) {
    providerRegistry.register(new TVMazeProvider())
    console.log('[shows] TVMazeProvider registered')
  }

  // ── AnimeSchedule ────────────────────────────────────────
  if (!providerRegistry.getProvider('AnimeSchedule')) {
    let token: string | undefined
    try {
      token = (await settings.get('animeScheduleApiToken')) as
        | string
        | undefined
    } catch {
      /* settings not available outside Devvit runtime */
    }
    if (!token) {
      token = process.env.ANIMESCHEDULE_API_TOKEN
    }
    if (token) {
      try {
        providerRegistry.register(new AnimeScheduleProvider(token))
        console.log('[shows] AnimeScheduleProvider registered')
      } catch (err) {
        console.error('[shows] Failed to register AnimeScheduleProvider:', err)
      }
    } else {
      console.warn(
        '[shows] ANIMESCHEDULE_API_TOKEN not available — AnimeSchedule provider not registered.',
      )
    }
  }

  // ── SIMKL ────────────────────────────────────────────────
  if (!providerRegistry.getProvider('SIMKL')) {
    let simklClientId: string | undefined
    try {
      simklClientId = (await settings.get('simklClientId')) as
        | string
        | undefined
    } catch {}
    if (!simklClientId) {
      simklClientId = process.env.SIMKL_CLIENT_ID
    }
    if (simklClientId) {
      try {
        const provider = new SIMKLProvider(simklClientId)

        let simklApiToken: string | undefined
        try {
          simklApiToken = (await settings.get('simklApiToken')) as
            | string
            | undefined
        } catch {}
        if (!simklApiToken) {
          simklApiToken = process.env.SIMKL_API_TOKEN
        }
        if (simklApiToken) {
          provider.setApiToken(simklApiToken)
        }

        providerRegistry.register(provider)
        console.log(
          '[shows] SIMKLProvider registered' +
            (simklApiToken ? ' (with API token)' : ' (client_id only)'),
        )
      } catch (err) {
        console.error('[shows] Failed to register SIMKLProvider:', err)
      }
    } else {
      console.warn(
        '[shows] SIMKL_CLIENT_ID not available — SIMKL provider not registered.',
      )
    }
  }

  // ── AniList (public GraphQL API; optional token raises rate limits) ─────
  if (!providerRegistry.getProvider('AniList')) {
    let anilistToken: string | undefined
    try {
      anilistToken = (await settings.get('anilistApiToken')) as
        | string
        | undefined
    } catch {}
    if (!anilistToken) {
      anilistToken = process.env.ANILIST_API_TOKEN
    }
    try {
      providerRegistry.register(new AniListProvider(anilistToken))
      console.log(
        '[shows] AniListProvider registered' +
          (anilistToken ? ' (with API token)' : ' (public API)'),
      )
    } catch (err) {
      console.error('[shows] Failed to register AniListProvider:', err)
    }
  }
}

const searchService = new SearchService(providerRegistry)
const storage = new StorageService()

/** GET /api/v1/shows/upcoming-episode?showId=animeschedule-tunshi-xingkong&season=4
 * Returns the first matching upcoming episode so the dialog can show it before saving. */
export async function handleGetUpcomingEpisode(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(
    reqMsg.url ?? '',
    `http://${reqMsg.headers.host ?? 'localhost'}`,
  )
  const showId = url.searchParams.get('showId')
  const season = Number(url.searchParams.get('season')) || 1

  if (!showId) {
    writeJson(400, {error: 'Missing showId', status: 400}, rspMsg)
    return
  }

  try {
    const sourceMatch = showId.match(/^(tvmaze|animeschedule|simkl|anilist)-/)
    const externalId = sourceMatch
      ? showId.slice(sourceMatch[0].length)
      : showId
    // Only query the provider that sourced this show — avoids 404s from
    // running SIMKL/AnimeSchedule IDs against TVMaze and vice versa.
    const sourceProvider = sourceMatch
      ? providerRegistry.getProvider(sourceMatch[1]!)
      : null
    const providers = sourceProvider
      ? [sourceProvider]
      : providerRegistry.getAllProviders()
    for (const provider of providers) {
      try {
        const episodes = await provider.getEpisodes(externalId)
        if (episodes.length === 0) continue

        const seasonEps = episodes.filter(ep => ep.seasonNumber === season)
        if (seasonEps.length === 0) continue

        const upcoming = seasonEps.filter(ep => !ep.isAired && ep.airDate)
        const sorted = (upcoming.length > 0 ? upcoming : seasonEps).sort(
          (a, b) => a.episodeNumber - b.episodeNumber,
        )
        const target = sorted[0]
        if (!target) continue

        const data = {
          episodeNumber: target.episodeNumber,
          title: target.title,
          airDate: target.airDate,
          airTime: target.airTime ?? undefined,
          isAired: target.isAired,
        }
        writeJson(200, {success: true, data}, rspMsg)
        return
      } catch {}
    }

    writeJson(200, {success: true, data: null}, rspMsg)
  } catch (err) {
    const msg = `Upcoming episode lookup failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

export async function handleSearchShows(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(
    reqMsg.url ?? '',
    `http://${reqMsg.headers.host ?? 'localhost'}`,
  )
  const query = url.searchParams.get('q')

  if (!query || query.trim().length === 0) {
    const rsp: SearchShowsRsp = {
      error: 'Missing query parameter "q"',
      status: 400,
    }
    writeJson(400, rsp, rspMsg)
    return
  }

  try {
    const {shows, providerStatus} = await searchService.searchShows(
      query.trim(),
    )
    // Upload external posters to Reddit CDN so the webview can display them
    const imageUploader = new ImageUploadService(storage)
    await imageUploader.uploadShowPosters(shows)
    const data: SearchShowsResult[] = shows.map(s => ({
      id: s.id,
      title: s.title,
      year: s.year,
      imageUrl: s.imageUrl,
      summary: s.summary,
      network: s.network,
      status: s.status,
      genres: s.genres,
      type: s.type,
      source: s.source,
    }))
    const rsp: SearchShowsRsp = {success: true, data, providerStatus}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Search failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: SearchShowsRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

/** GET /api/v1/subreddit — returns the current subreddit name.
 * Used by the client to auto-fill the track dialog's subreddit field.
 * Only works in a real Devvit install context; falls back to empty in dev. */
export async function handleGetSubreddit(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const subreddit = await reddit.getCurrentSubreddit()
    writeJson(200, {success: true, name: subreddit.name ?? ''}, rspMsg)
  } catch (err) {
    // Dev environment or unauthenticated — return empty so client falls back
    console.warn('[shows] getCurrentSubreddit failed (expected in dev):', err)
    writeJson(200, {success: true, name: ''}, rspMsg)
  }
}

/** POST /api/v1/shows/sync — manually trigger episode sync for a tracked show. */
export async function handleSyncShow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{trackedId: string}>(reqMsg)
    if (!body.trackedId) {
      writeJson(400, {error: 'Missing trackedId', status: 400}, rspMsg)
      return
    }

    const raw = await storage.get(`tracked:${body.trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow

    const episodeWorker = new EpisodeWorker(storage)
    const posts = await episodeWorker.discoverNewEpisodesForShow(tracked)
    writeJson(200, {success: true, episodesFound: posts.length}, rspMsg)
  } catch (err) {
    const msg = `Sync failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/v1/shows/episodes?trackedId=xxx
 * Returns all episodes for a tracked show with their post statuses. */
export async function handleGetTrackedEpisodes(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(
    reqMsg.url ?? '',
    `http://${reqMsg.headers.host ?? 'localhost'}`,
  )
  const trackedId = url.searchParams.get('trackedId')

  if (!trackedId) {
    writeJson(400, {error: 'Missing trackedId', status: 400}, rspMsg)
    return
  }

  try {
    const raw = await storage.get(`tracked:${trackedId}`)
    if (!raw) {
      writeJson(200, {success: true, data: []}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow

    const episodeRepo = new EpisodeRepository(storage)
    const postRepo = new PostRepository(storage)
    const episodes = await episodeRepo.getByShowId(tracked.show.id)
    const posts = await postRepo.getByTrackedShowId(trackedId)
    // Multiple records can exist per episode (legacy duplicate-creation bug) —
    // surface only the most recently created record's status.
    const latestPostByEpisode = indexLatestPosts(posts)

    const data: EpisodeWithStatus[] = episodes
      .filter(ep => ep.seasonNumber === tracked.season)
      .sort((a, b) => a.episodeNumber - b.episodeNumber)
      .map(ep => {
        const post = latestPostByEpisode.get(ep.id)
        return {
          episodeId: ep.id,
          episodeNumber: ep.episodeNumber,
          seasonNumber: ep.seasonNumber,
          title: ep.title,
          airDate: ep.airDate,
          airTime: ep.airTime,
          isAired: ep.isAired,
          postStatus: (post?.status ?? null) as ScheduledPostStatusForUI | null,
          redditPostId: post?.redditPostId,
          scheduledAt: post?.scheduledAt,
          errorMessage: post?.errorMessage,
          trackedShowId: trackedId,
          postId: post?.id,
        }
      })

    writeJson(200, {success: true, data}, rspMsg)
  } catch (err) {
    const msg = `Episodes fetch failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/v1/shows/seasons?id=tvmaze-123
 * Returns season list for a TVMaze show so the moderator can pick one. */
export async function handleGetSeasons(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const url = new URL(
    reqMsg.url ?? '',
    `http://${reqMsg.headers.host ?? 'localhost'}`,
  )
  const id = url.searchParams.get('id')

  if (!id?.startsWith('tvmaze-')) {
    writeJson(
      400,
      {
        error: 'Missing or invalid show id (expected tvmaze- prefix)',
        status: 400,
      },
      rspMsg,
    )
    return
  }

  const externalId = id.replace('tvmaze-', '')
  const tvmaze = providerRegistry.getProvider('TVMaze') as
    | TVMazeProvider
    | undefined

  if (!tvmaze) {
    writeJson(
      500,
      {error: 'TVMaze provider not available', status: 500},
      rspMsg,
    )
    return
  }

  try {
    const seasons = await tvmaze.getSeasons(externalId)
    const data: SeasonResult[] = seasons
      .filter(s => s.number > 0) // Skip season 0 (specials)
      .map(s => ({
        seasonNumber: s.number,
        episodeCount: s.episodeOrder,
        premiereDate: s.premiereDate || '',
        endDate: s.endDate || null,
        name: s.name || null,
      }))
    writeJson(200, {success: true as const, data}, rspMsg)
  } catch (err) {
    const msg = `Seasons fetch failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

export async function handleTrackShow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<TrackShowReq>(reqMsg)
    if (!body.show || !body.subreddit || !body.season) {
      const rsp: TrackShowRsp = {
        error: 'Missing show, subreddit, or season',
        status: 400,
      }
      writeJson(400, rsp, rspMsg)
      return
    }

    const id = storage.generateId()
    const now = new Date()
    const trackedShow: TrackedShow = {
      id,
      show: {
        id: body.show.id,
        title: body.show.title,
        year: body.show.year,
        imageUrl: body.show.imageUrl,
        summary: body.show.summary,
        network: body.show.network,
        status: body.show.status,
        genres: body.show.genres,
        type: body.show.type,
        source: body.show.source,
        createdAt: now,
        updatedAt: now,
      },
      subreddit: body.subreddit,
      season: body.season,
      // Auto-detect the franchise season from the title when the client didn't
      // explicitly provide one (e.g. "Slay The Gods 2" → 2). null = no override.
      titleSeason:
        body.titleSeason === undefined
          ? detectSeasonFromTitle(body.show.title)
          : (body.titleSeason ?? undefined),
      isActive: true,
      postLeadTimeMinutes: body.postLeadTimeMinutes ?? 60,
      titleTemplate: body.titleTemplate,
      flairTemplateId: body.flairTemplateId,
      flairText: body.flairText,
      backfillAiredEpisodes: body.backfillAiredEpisodes ?? false,
      spoilerSynopsis: body.spoilerSynopsis ?? false,
      createdAt: now,
      updatedAt: now,
    }

    await storage.set(`tracked:${id}`, JSON.stringify(trackedShow))
    await storage.hset('tracked:all', id, '1')
    await storage.hset(`tracked:subreddit:${body.subreddit}`, id, '1')
    await storage.set(`show:${body.show.id}`, JSON.stringify(trackedShow.show))

    // Enrich the tracked show with the provider's full detail right away.
    // Search results omit the synopsis (and often network/genres/studios) —
    // the episode-discussion body falls back to show.summary whenever an
    // episode has no synopsis, so without this the very first posts would
    // show no synopsis at all until the next 2-hour sync refreshed the show.
    // Best-effort: failure is non-fatal (the periodic sync will catch up).
    try {
      const showExternalId =
        trackedShow.show.externalId ??
        trackedShow.show.id.replace(
          /^(tvmaze|animeschedule|simkl|anilist)-/,
          '',
        )
      const sourceProvider = trackedShow.show.source
        ? providerRegistry.getProvider(trackedShow.show.source)
        : null
      const providers = sourceProvider
        ? [sourceProvider]
        : providerRegistry.getAllProviders()
      for (const provider of providers) {
        const freshShow = await provider.getShow(showExternalId)
        if (!freshShow) continue
        if (!freshShow.externalId) freshShow.externalId = showExternalId
        // Guard: never replace a valid show with a corrupted one.
        const idOk = freshShow.id && !freshShow.id.endsWith('undefined')
        if (!idOk || !freshShow.title) {
          console.warn(
            `[shows] Track enrichment returned an invalid show ` +
              `(id="${freshShow.id}", title="${freshShow.title}") — keeping search result data`,
          )
          break
        }
        freshShow.createdAt = trackedShow.show.createdAt
        freshShow.updatedAt = new Date()
        // Preserve a previously-backfilled broadcast timezone and the AniList
        // external/streaming links when the fresh detail doesn't carry them
        // (e.g. SIMKL has no country and no link data for this show).
        if (!freshShow.timezone) freshShow.timezone = trackedShow.show.timezone
        if (!freshShow.externalLinks?.length)
          freshShow.externalLinks = trackedShow.show.externalLinks
        if (!freshShow.streamingLinks?.length)
          freshShow.streamingLinks = trackedShow.show.streamingLinks
        if (!freshShow.writers?.length)
          freshShow.writers = trackedShow.show.writers
        if (!freshShow.directors?.length)
          freshShow.directors = trackedShow.show.directors
        trackedShow.show = freshShow
        await storage.set(`tracked:${id}`, JSON.stringify(trackedShow))
        await storage.set(
          `show:${trackedShow.show.id}`,
          JSON.stringify(trackedShow.show),
        )
        console.log(
          `[shows] Enriched tracked show "${trackedShow.show.title}" with provider detail ` +
            `(summary ${freshShow.summary ? '✓' : '✗'})`,
        )
        break
      }
    } catch (err) {
      console.warn(
        '[shows] Track-time show enrichment failed (2-hour sync will retry): ' +
          (err instanceof Error ? err.message : String(err)),
      )
    }

    // Immediately discover episodes for the tracked season so the dashboard
    // and schedule populate right away instead of waiting for the next
    // 15-minute scheduler tick. Failure here is non-fatal — the background
    // scheduler will catch up on the next tick.
    let episodesFound = 0
    const episodeWorker = new EpisodeWorker(storage)
    try {
      const posts = await episodeWorker.discoverNewEpisodesForShow(trackedShow)
      episodesFound = posts.length
      console.log(
        `[shows] Tracked ${trackedShow.show.title}: ${episodesFound} episodes scheduled`,
      )

      // Immediately process the scheduling for this show — transition pending
      // posts to scheduled (or cancelled for already-aired episodes) so the
      // dashboard shows correct statuses instantly instead of waiting for
      // the 15-minute tick.
      if (posts.length > 0) {
        const scheduleService = new ScheduleService(storage)
        scheduleService.setRedditPostService(new RedditPostService())
        await scheduleService.processScheduleTick([trackedShow])
      }
    } catch (err) {
      console.error(
        '[shows] Immediate episode discovery failed (scheduler will retry):',
        err,
      )
    }

    const rsp: TrackShowRsp = {success: true, id, episodesFound}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Track failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: TrackShowRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

export async function handleListTracked(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const subreddit = url.searchParams.get('subreddit')

    let ids: string[]
    if (subreddit) {
      ids = await storage.hkeys(`tracked:subreddit:${subreddit}`)
    } else {
      ids = await storage.hkeys('tracked:all')
    }

    if (ids.length === 0) {
      const rsp: ListTrackedShowsRsp = {success: true, data: []}
      writeJson(200, rsp, rspMsg)
      return
    }

    const rawResults = await storage.mget(ids.map(id => `tracked:${id}`))
    const imageUploader = new ImageUploadService(storage)
    const data: TrackedShowItem[] = []
    for (const r of rawResults) {
      if (r === null) continue
      const t = JSON.parse(r)
      data.push({
        id: t.id,
        showId: t.show.id,
        title: t.show.title,
        year: t.show.year,
        imageUrl: await imageUploader.uploadIfExternal(t.show.imageUrl),
        network: t.show.network,
        isActive: t.isActive,
      })
    }

    const rsp: ListTrackedShowsRsp = {success: true, data}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `List failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: ListTrackedShowsRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

export async function handleUntrackShow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{id: string; subreddit: string}>(reqMsg)
    if (!body.id) {
      const rsp: UntrackShowRsp = {error: 'Missing id', status: 400}
      writeJson(400, rsp, rspMsg)
      return
    }

    // Cancel all pending/scheduled posts for this show so they don't
    // persist as orphans and inflate the "Upcoming" dashboard count.
    // This must happen BEFORE deleting the tracked show record, since
    // cancelPendingPosts needs the show to still exist to look up posts.
    const scheduleService = new ScheduleService(storage)
    const cancelled = await scheduleService.cancelPendingPosts(body.id)
    console.log(
      `[shows] Untracked ${body.id}: cancelled ${cancelled} pending/scheduled posts`,
    )

    await storage.del(`tracked:${body.id}`)
    await storage.hdel('tracked:all', [body.id])
    if (body.subreddit) {
      await storage.hdel(`tracked:subreddit:${body.subreddit}`, [body.id])
    }

    const rsp: UntrackShowRsp = {success: true}
    writeJson(200, rsp, rspMsg)
  } catch (err) {
    const msg = `Untrack failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    const rsp: UntrackShowRsp = {error: msg, status: 500}
    writeJson(500, rsp, rspMsg)
  }
}

/** POST /api/v1/shows/delete — permanently delete a show: its Discussion Hub
 * and every posted episode thread are deleted from Reddit, pending/scheduled
 * posts are cancelled, and all tracking/episode/post records are removed. */
export async function handleDeleteShow(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{id: string; subreddit: string}>(reqMsg)
    if (!body.id) {
      writeJson(400, {error: 'Missing id', status: 400}, rspMsg)
      return
    }
    const raw = await storage.get(`tracked:${body.id}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow

    // Cancel pending/scheduled posts first so they don't persist as orphans.
    const scheduleService = new ScheduleService(storage)
    const cancelled = await scheduleService.cancelPendingPosts(body.id)

    // Delete the hub post + every posted discussion thread (best-effort —
    // a post that's already gone on Reddit shouldn't block the cleanup).
    const redditPostService = new RedditPostService()
    const postRepo = new PostRepository(storage)
    const posts = await postRepo.getByTrackedShowId(body.id)
    let deleted = 0
    let failed = 0

    const redditIds = [
      ...(tracked.hubPostId ? [tracked.hubPostId] : []),
      ...posts
        .filter(p => p.status === 'posted' && p.redditPostId)
        .map(p => p.redditPostId!),
    ]
    for (const redditId of redditIds) {
      try {
        await redditPostService.deletePost(redditId)
        deleted++
      } catch (err) {
        failed++
        console.error(
          `[shows] Delete Reddit post ${redditId} failed: ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
    }

    // Remove all post + episode records, then drop tracking.
    for (const post of posts) {
      await postRepo.delete(post.id).catch(() => {})
    }
    await new EpisodeRepository(storage)
      .deleteByShowId(tracked.show.id)
      .catch(() => {})
    await storage.del(`tracked:${body.id}`)
    await storage.hdel('tracked:all', [body.id])
    if (body.subreddit) {
      await storage.hdel(`tracked:subreddit:${body.subreddit}`, [body.id])
    }

    console.log(
      `[shows] Deleted ${body.id}: cancelled ${cancelled} pending/scheduled, ` +
        `deleted ${deleted} Reddit posts, ${failed} failed`,
    )
    writeJson(200, {success: true, cancelled, deleted, failed}, rspMsg)
  } catch (err) {
    const msg = `Delete show failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/v1/shows/settings?trackedId=xxx — get tracked show config for Edit Settings dialog. */
export async function handleGetShowSettings(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const trackedId = url.searchParams.get('trackedId')
    if (!trackedId) {
      writeJson(400, {error: 'Missing trackedId', status: 400}, rspMsg)
      return
    }
    const raw = await storage.get(`tracked:${trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const t = JSON.parse(raw) as TrackedShow
    writeJson(
      200,
      {
        success: true,
        data: {
          show: {
            id: t.show.id,
            title: t.show.title,
            year: t.show.year,
            imageUrl: t.show.imageUrl,
            network: t.show.network,
            source: t.show.source,
          },
          season: t.season,
          titleSeason: t.titleSeason ?? null,
          titleTemplate: t.titleTemplate ?? '',
          postLeadTimeMinutes: t.postLeadTimeMinutes,
          flairTemplateId: t.flairTemplateId ?? null,
          flairText: t.flairText ?? null,
          backfillAiredEpisodes: t.backfillAiredEpisodes ?? false,
          spoilerSynopsis: t.spoilerSynopsis ?? false,
          hubPostId: t.hubPostId ?? null,
        },
      },
      rspMsg,
    )
  } catch (err) {
    const msg = `Get show settings failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/shows/settings — update tracked show config. */
export async function handleUpdateShowSettings(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{
      trackedId: string
      titleTemplate?: string
      postLeadTimeMinutes?: number
      flairTemplateId?: string
      flairText?: string
      backfillAiredEpisodes?: boolean
      spoilerSynopsis?: boolean
      titleSeason?: number | null
    }>(reqMsg)
    if (!body.trackedId) {
      writeJson(400, {error: 'Missing trackedId', status: 400}, rspMsg)
      return
    }
    const raw = await storage.get(`tracked:${body.trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const t = JSON.parse(raw) as TrackedShow
    if (body.titleTemplate !== undefined) t.titleTemplate = body.titleTemplate
    if (body.postLeadTimeMinutes !== undefined)
      t.postLeadTimeMinutes = body.postLeadTimeMinutes
    // null/undefined clears the flair (revert to subreddit default).
    if (body.flairTemplateId !== undefined)
      t.flairTemplateId = body.flairTemplateId || undefined
    if (body.flairText !== undefined) t.flairText = body.flairText || undefined
    if (body.backfillAiredEpisodes !== undefined)
      t.backfillAiredEpisodes = body.backfillAiredEpisodes
    if (body.spoilerSynopsis !== undefined)
      t.spoilerSynopsis = body.spoilerSynopsis
    // null clears the override (revert to the episode's real season).
    if (body.titleSeason !== undefined)
      t.titleSeason = body.titleSeason ?? undefined
    t.updatedAt = new Date()
    await storage.set(`tracked:${body.trackedId}`, JSON.stringify(t))
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Update show settings failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** GET /api/v1/shows/hub-content?trackedId=... — fetch the live Discussion Hub
 * post (title/body) so the edit dialog loads the current Reddit content. */
export async function handleGetHubContent(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const url = new URL(
      reqMsg.url ?? '',
      `http://${reqMsg.headers.host ?? 'localhost'}`,
    )
    const trackedId = url.searchParams.get('trackedId')
    if (!trackedId) {
      writeJson(400, {error: 'Missing trackedId', status: 400}, rspMsg)
      return
    }
    // Only subreddit moderators may edit the hub post.
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const raw = await storage.get(`tracked:${trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow
    if (!tracked.hubPostId) {
      writeJson(
        404,
        {error: 'This show has no Discussion Hub post yet', status: 404},
        rspMsg,
      )
      return
    }
    const content = await new RedditPostService().getPostContent(
      tracked.hubPostId,
    )
    writeJson(
      200,
      {
        success: true as const,
        data: {title: content.title, body: content.body},
      },
      rspMsg,
    )
  } catch (err) {
    const msg = `Get hub content failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/shows/hub-edit — edit the Discussion Hub post body in place. */
export async function handleEditHubPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{trackedId: string; newBody: string}>(reqMsg)
    if (!body.trackedId || !body.newBody) {
      writeJson(
        400,
        {error: 'Missing trackedId or newBody', status: 400},
        rspMsg,
      )
      return
    }
    if (body.newBody.trim().length === 0) {
      writeJson(400, {error: 'Post body cannot be empty', status: 400}, rspMsg)
      return
    }
    // Only subreddit moderators may edit the hub post.
    const auth = await requireModerator(rspMsg)
    if (!auth.ok) return

    const raw = await storage.get(`tracked:${body.trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow
    if (!tracked.hubPostId) {
      writeJson(
        404,
        {error: 'This show has no Discussion Hub post yet', status: 404},
        rspMsg,
      )
      return
    }
    await new RedditPostService().editPost(tracked.hubPostId, body.newBody)
    console.log(
      `[shows] Hub edited: trackedId="${body.trackedId}" redditPostId="${tracked.hubPostId}"`,
    )
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    if (err instanceof RedditApiError) {
      const status = err.code === 'NOT_FOUND' ? 404 : 500
      console.error(
        `Hub edit failed: ${err.message} (code=${err.code ?? 'unknown'})`,
      )
      writeJson(status, {error: err.message, status}, rspMsg)
      return
    }
    const msg = `Hub edit failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/shows/hub-delete — delete the Discussion Hub post from Reddit
 * and forget it, so the scheduler recreates it on the next sync tick. */
export async function handleDeleteHubPost(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{trackedId: string}>(reqMsg)
    if (!body.trackedId) {
      writeJson(400, {error: 'Missing trackedId', status: 400}, rspMsg)
      return
    }
    const raw = await storage.get(`tracked:${body.trackedId}`)
    if (!raw) {
      writeJson(404, {error: 'Tracked show not found', status: 404}, rspMsg)
      return
    }
    const tracked = JSON.parse(raw) as TrackedShow
    if (!tracked.hubPostId) {
      writeJson(200, {success: true as const}, rspMsg)
      return
    }
    // Best-effort — a hub that is already gone on Reddit shouldn't block cleanup.
    try {
      await new RedditPostService().deletePost(tracked.hubPostId)
    } catch (err) {
      console.error(
        `[shows] Delete hub post ${tracked.hubPostId} failed: ` +
          (err instanceof Error ? err.message : String(err)),
      )
    }
    tracked.hubPostId = undefined
    tracked.hubBodyHash = undefined
    await storage.set(`tracked:${body.trackedId}`, JSON.stringify(tracked))
    console.log(`[shows] Hub deleted: trackedId="${body.trackedId}"`)
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Hub delete failed: ${err instanceof Error ? err.message : String(err)}`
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
