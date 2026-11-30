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
import {context, reddit, settings} from '@devvit/web/server'
import type {PartialJsonValue} from '@devvit/web/shared'
import type {
  AppInfoRsp,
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
import {decodeHtmlEntities} from '../../../shared/utils/decodeHtmlEntities.ts'
import {detectSeasonFromTitle} from '../../../shared/utils/seasonDetection.ts'
import {AniListProvider} from '../../providers/anilist/AniListProvider.ts'
import {AnimeScheduleProvider} from '../../providers/animeschedule/AnimeScheduleProvider.ts'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import {SIMKLProvider} from '../../providers/simkl/SIMKLProvider.ts'
import {TVDBProvider} from '../../providers/tvdb/TVDBProvider.ts'
import {TVMazeProvider} from '../../providers/tvmaze/TVMazeProvider.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {
  indexLatestPosts,
  PostRepository,
} from '../../repositories/PostRepository.ts'
import {ShowRepository} from '../../repositories/ShowRepository.ts'
import {logAudit} from '../../services/audit/AuditLog.ts'
import {ImageUploadService} from '../../services/ImageUploadService.ts'
import {
  RedditApiError,
  RedditPostService,
} from '../../services/reddit/RedditPostService.ts'
import {SearchService} from '../../services/SearchService.ts'
import {ScheduleService} from '../../services/schedule/ScheduleService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {
  AIR_TIME_ENRICHMENT_VERSION,
  applyWeeklySlotToEpisodes,
  refreshWeeklyAirSlotIfNeeded,
} from '../../utils/airTimeEnrichment.ts'
import {readJson, writeJson} from '../../utils/httpUtils.ts'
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

  // ── TVDB (requires API key) ───────────────────────────────
  if (!providerRegistry.getProvider('TVDB')) {
    let tvdbApiKey: string | undefined
    try {
      tvdbApiKey = (await settings.get('tvdbApiKey')) as string | undefined
    } catch {}
    if (!tvdbApiKey) {
      tvdbApiKey = process.env.TVDB_API_KEY ?? process.env.THE_TVDB_API_KEY
    }
    if (tvdbApiKey) {
      try {
        providerRegistry.register(new TVDBProvider(tvdbApiKey))
        console.log('[shows] TVDBProvider registered')
      } catch (err) {
        console.error('[shows] Failed to register TVDBProvider:', err)
      }
    } else {
      console.warn(
        '[shows] TVDB_API_KEY not available — TVDB provider not registered.',
      )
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

        let seasonEps = episodes.filter(ep => ep.seasonNumber === season)
        // Fall back to all episodes when no match for the requested season.
        // This handles sequel shows where the provider numbers episodes
        // differently from the franchise season (e.g. SIMKL lists
        // "Skeleton Knight II" as season 1 internally, but the user
        // tracks it as franchise season 2).
        if (seasonEps.length === 0) seasonEps = episodes
        if (seasonEps.length === 0) continue

        // Undated episodes (no confirmed air date) are never a preview target.
        const datedEps = seasonEps.filter(ep => ep.airDate)
        const upcoming = datedEps.filter(ep => !ep.isAired)
        const sorted = (upcoming.length > 0 ? upcoming : datedEps).sort(
          (a, b) => a.episodeNumber - b.episodeNumber,
        )
        const target = sorted[0]
        if (!target) continue

        // Load the stored show record (which has weeklyAirSlot from
        // AnimeSchedule) and apply it to the fresh episode, so the
        // dialog shows the correct air time and source label.
        let showTimezone: string | undefined
        let airTimeSource: string | undefined
        try {
          const showRepo = new ShowRepository(storage)
          const storedShow = await showRepo.getById(showId)
          showTimezone = storedShow?.timezone ?? undefined

          console.log(
            `[UpcomingEp] showId=${showId} storedShow=${!!storedShow} ` +
              `weeklyAirSlot=${JSON.stringify(storedShow?.weeklyAirSlot ?? null)} ` +
              `target.airTime=${target.airTime ?? 'undefined'} airDate=${target.airDate}`,
          )

          // Apply weeklyAirSlot if available — this sets airTime +
          // airTimeVersion on the fresh episode so the dialog shows
          // the correct time.
          if (storedShow?.weeklyAirSlot && !target.airTime) {
            applyWeeklySlotToEpisodes(storedShow, [target])
            console.log(
              `[UpcomingEp] Applied weeklyAirSlot to episode: ` +
                `airTime=${target.airTime ?? 'undefined'} ` +
                `airTimeVersion=${target.airTimeVersion ?? 'undefined'}`,
            )
          } else if (!storedShow?.weeklyAirSlot && storedShow) {
            console.log(
              `[UpcomingEp] No weeklyAirSlot for "${storedShow.title}" — fetching from AnimeSchedule`,
            )
            // No slot yet — fetch it on-demand so the dialog shows the
            // correct air time even before the first sync tick runs.
            try {
              const slotChanged = await refreshWeeklyAirSlotIfNeeded(
                {
                  show: storedShow,
                  id: showId,
                  subreddit: '',
                  season: 1,
                  isActive: true,
                } as TrackedShow,
                6 * 3600_000, // 6h default interval
                storage,
              )
              if (slotChanged) {
                await new ShowRepository(storage).save(storedShow)
                applyWeeklySlotToEpisodes(storedShow, [target])
                console.log(
                  `[UpcomingEp] On-demand slot fetched: airTime=${target.airTime ?? 'undefined'} airTimeVersion=${target.airTimeVersion ?? 'undefined'}`,
                )
              }
            } catch (err) {
              console.warn(
                `[UpcomingEp] On-demand slot fetch failed: ${err instanceof Error ? err.message : String(err)}`,
              )
            }
          } else if (!storedShow) {
            // No stored show yet (first-time tracking). For Western TV shows,
            // TVMaze/TVDB often lack real air times — try SIMKL.
            // (Also handled below as fallback when AnimeSchedule can't help.)
          } else {
            console.log(
              `[UpcomingEp] Episode already has airTime=${target.airTime} — skipping slot application`,
            )
          }

          // Determine source: AnimeSchedule if weeklyAirSlot was applied,
          // otherwise the primary provider.
          if (airTimeSource) {
            // already set by enrichment above
          } else if (
            storedShow?.weeklyAirSlot &&
            target.airTimeVersion === AIR_TIME_ENRICHMENT_VERSION
          ) {
            airTimeSource = 'AnimeSchedule'
          } else {
            airTimeSource =
              sourceMatch?.[1] ??
              provider.constructor.name.replace(/Provider$/, '')
          }
          console.log(
            `[UpcomingEp] airTimeSource=${airTimeSource} airTimeVersion=${target.airTimeVersion ?? 'undefined'}`,
          )

          // Also try the fresh provider for timezone if stored is missing.
          if (!showTimezone) {
            try {
              const freshShow = await provider.getShow(externalId)
              showTimezone = freshShow?.timezone ?? undefined
            } catch {
              /* non-fatal */
            }
          }

          // SIMKL fallback: when AnimeSchedule can't help (Western TV shows
          // on TVMaze/TVDB) and we still have no real air time, try SIMKL.
          if (
            !target.airTime ||
            airTimeSource === 'tvmaze' ||
            airTimeSource === 'tvdb'
          ) {
            const src = (sourceMatch?.[1] ?? '').toLowerCase()
            if ((src === 'tvmaze' || src === 'tvdb') && !target.airTime) {
              try {
                let showTitle = storedShow?.title ?? ''
                if (!showTitle) {
                  try {
                    const freshShow = await provider.getShow(externalId)
                    showTitle = freshShow?.title ?? ''
                  } catch {
                    /* use empty */
                  }
                }

                // The registry types providers through IEpisodeProvider, which
                // doesn't expose provider-specific fields — SIMKL carries its id.
                const simkl = providerRegistry.getProvider(
                  'SIMKL',
                ) as unknown as {clientId: string} | undefined
                if (simkl?.clientId && showTitle) {
                  console.log(
                    `[UpcomingEp] Trying SIMKL enrichment for "${showTitle}"`,
                  )
                  const searchUrl = `https://api.simkl.com/search/tv?client_id=${encodeURIComponent(simkl.clientId)}&q=${encodeURIComponent(showTitle)}`
                  const searchRsp = await fetch(searchUrl, {
                    signal: AbortSignal.timeout(10_000),
                  })
                  if (searchRsp.ok) {
                    const results = (await searchRsp.json()) as Array<{
                      title: string
                      year: number
                      ids: {simkl_id: number}
                    }>
                    const match =
                      results.find(
                        r => r.title?.toLowerCase() === showTitle.toLowerCase(),
                      ) ?? results[0]
                    if (match?.ids?.simkl_id) {
                      const detailRsp = await fetch(
                        `https://api.simkl.com/tv/${match.ids.simkl_id}?client_id=${encodeURIComponent(simkl.clientId)}`,
                        {signal: AbortSignal.timeout(10_000)},
                      )
                      if (detailRsp.ok) {
                        const detail = (await detailRsp.json()) as {
                          airs?: {
                            day?: string
                            time?: string
                            timezone?: string
                          }
                          network?: string
                        }
                        if (detail.airs?.time && detail.airs?.timezone) {
                          const DAYS: Record<string, number> = {
                            sunday: 0,
                            monday: 1,
                            tuesday: 2,
                            wednesday: 3,
                            thursday: 4,
                            friday: 5,
                            saturday: 6,
                          }
                          const m = detail.airs.time
                            .trim()
                            .match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i)
                          if (m) {
                            let h = parseInt(m[1]!, 10)
                            if (m[3]!.toUpperCase() === 'AM' && h === 12) h = 0
                            else if (m[3]!.toUpperCase() === 'PM' && h !== 12)
                              h += 12
                            const time24 = `${String(h).padStart(2, '0')}:${m[2]!}`
                            const tmpShow = {
                              weeklyAirSlot: {
                                weekday:
                                  DAYS[detail.airs.day?.toLowerCase() ?? ''] ??
                                  0,
                                time: time24,
                                timezone: detail.airs.timezone,
                                lastValidatedAt: new Date().toISOString(),
                              },
                            }
                            applyWeeklySlotToEpisodes(tmpShow, [target])
                            showTimezone = detail.airs.timezone
                            airTimeSource = 'SIMKL'
                            console.log(
                              `[UpcomingEp] SIMKL enrichment: airTime=${target.airTime} tz=${detail.airs.timezone}`,
                            )
                          }
                        }
                      }
                    }
                  }
                }
              } catch {
                /* non-fatal */
              }
            }
          }
        } catch (err) {
          console.error(
            `[UpcomingEp] Error loading stored show: ${err instanceof Error ? err.message : String(err)}`,
          )
        }

        const data = {
          episodeNumber: target.episodeNumber,
          title: target.title,
          airDate: target.airDate,
          airTime: target.airTime ?? undefined,
          isAired: target.isAired,
          airDateTimeUtc: target.airDateTimeUtc ?? undefined,
          showTimezone,
          airTimeSource,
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

/** GET /api/v1/app-info — the version of the app installed in this community.
 *  Read from the Devvit request context, so it reflects what is actually
 *  running here (playtest builds carry a build suffix, e.g. 0.0.71.42).
 *  Safe for public use: it only exposes the app's own version and the
 *  subreddit it is already running in. The client hides the line when the
 *  platform reports no version (local dev). */
export function handleGetAppInfo(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): void {
  const rsp: AppInfoRsp = {
    success: true,
    version: context.appVersion ?? '',
    slug: context.appSlug ?? '',
    subreddit: context.subredditName ?? '',
  }
  writeJson(200, rsp, rspMsg)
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

    // Manual "Sync Now" is the escape hatch: it bypasses the discovery cadence
    // and the calendar cache, so a moderator never has to wait out a TTL.
    const episodeWorker = new EpisodeWorker(storage)
    const posts = await episodeWorker.discoverNewEpisodesForShow(tracked, true)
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
    // Count posted records per episode to detect duplicates
    const postedCountByEpisode = new Map<string, number>()
    for (const p of posts) {
      if (p.status === 'posted') {
        postedCountByEpisode.set(
          p.episodeId,
          (postedCountByEpisode.get(p.episodeId) ?? 0) + 1,
        )
      }
    }
    // Log all posts with duplicates for debugging
    for (const [epId, count] of postedCountByEpisode) {
      if (count > 1) {
        const dupes = posts.filter(
          p => p.episodeId === epId && p.status === 'posted',
        )
        console.log(
          `[Shows] DUPLICATE: episodeId=${epId} count=${count} records: ${dupes.map(p => `{id=${p.id} redditPostId=${p.redditPostId} createdAt=${p.createdAt}}`).join(', ')}`,
        )
      }
    }
    console.log(
      `[Shows] All ${posts.length} posts for trackedShow ${trackedId}: ${posts.map(p => `{id=${p.id} ep=${p.episodeId} status=${p.status} redditPostId=${p.redditPostId}}`).join(', ')}`,
    )

    // Filter by tracked season, with fallback to all episodes when the
    // provider numbers seasons differently (e.g. SIMKL lists sequel shows
    // as standalone season 1, but the user tracks as franchise season 2).
    let filtered = episodes.filter(ep => ep.seasonNumber === tracked.season)
    if (filtered.length === 0 && episodes.length > 0) filtered = episodes
    const data: EpisodeWithStatus[] = filtered
      .sort((a, b) => a.episodeNumber - b.episodeNumber)
      .map(ep => {
        const post = latestPostByEpisode.get(ep.id)
        return {
          episodeId: ep.id,
          episodeNumber: ep.episodeNumber,
          seasonNumber: ep.seasonNumber,
          title: decodeHtmlEntities(ep.title),
          airDate: ep.airDate,
          airTime: ep.airTime,
          airDateTimeUtc: ep.airDateTimeUtc ?? undefined,
          isAired: ep.isAired,
          postStatus: (post?.status ?? null) as ScheduledPostStatusForUI | null,
          redditPostId: post?.redditPostId,
          scheduledAt: post?.scheduledAt,
          errorMessage: post?.errorMessage,
          trackedShowId: trackedId,
          postId: post?.id,
          duplicateCount: postedCountByEpisode.get(ep.id) ?? 0,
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

    // Duplicate check: prevent tracking the same show twice in the same
    // subreddit.  Match by show.id (provider-specific ID like simkl-2333760).
    const existingTracked = await storage.hkeys('tracked:all')
    for (const trackedId of existingTracked) {
      const raw = await storage.get(`tracked:${trackedId}`)
      if (raw) {
        const existing = JSON.parse(raw) as TrackedShow
        if (
          existing.show.id === body.show.id &&
          existing.subreddit === body.subreddit
        ) {
          console.log(
            `[shows] Duplicate track blocked: "${body.show.title}" (${body.show.id}) already tracked as ${trackedId}`,
          )
          const rsp: TrackShowRsp = {
            error: `This show is already being tracked (season ${existing.season}). Untrack it first to re-track.`,
            status: 409,
          }
          writeJson(409, rsp, rspMsg)
          return
        }
      }
    }

    const id = storage.generateId()
    const now = new Date()
    // A moderator-supplied file upload arrives as a base64 data URL — upload
    // it to Reddit's CDN now so the stored value stays a plain URL.
    let extraImageUrl = body.extraImageUrl || undefined
    if (body.extraImageData) {
      const uploaded = await new ImageUploadService(storage).uploadFromDataUrl(
        body.extraImageData,
      )
      if (!uploaded) {
        writeJson(
          422,
          {
            error:
              'The extra picture could not be uploaded to Reddit. Please try a different file.',
            status: 422,
          },
          rspMsg,
        )
        return
      }
      extraImageUrl = uploaded
    }
    const trackedShow: TrackedShow = {
      id,
      show: {
        id: body.show.id,
        title: decodeHtmlEntities(body.show.title),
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
      // Auto-detect the franchise season from the title when the client
      // didn't explicitly provide one (e.g. "Slay The Gods 2" → 2).
      // Fallback: use the selected season number from the dialog.
      titleSeason:
        body.titleSeason != null
          ? body.titleSeason
          : (detectSeasonFromTitle(body.show.title) ??
            (body.season > 1 ? body.season : undefined)),
      isActive: true,
      postLeadTimeMinutes: body.postLeadTimeMinutes ?? 60,
      titleTemplate: body.titleTemplate,
      bodyTemplateOverride: body.bodyTemplateOverride || undefined,
      flairTemplateId: body.flairTemplateId,
      flairText: body.flairText,
      backfillAiredEpisodes: body.backfillAiredEpisodes ?? false,
      spoilerSynopsis: body.spoilerSynopsis ?? false,
      extraImageUrl: extraImageUrl,
      stickyPosition:
        body.stickyPosition != null
          ? (Math.min(4, Math.max(1, Math.round(body.stickyPosition))) as
              | 1
              | 2
              | 3
              | 4)
          : undefined,
      stickyDurationMinutes:
        body.stickyDurationMinutes != null
          ? Math.max(0, Math.round(body.stickyDurationMinutes))
          : undefined,
      createdAt: now,
      updatedAt: now,
    }

    await storage.set(`tracked:${id}`, JSON.stringify(trackedShow))
    await storage.hset('tracked:all', id, '1')
    await storage.hset(`tracked:subreddit:${body.subreddit}`, id, '1')
    await storage.set(`show:${body.show.id}`, JSON.stringify(trackedShow.show))

    const rsp: TrackShowRsp = {success: true, id, episodesFound: 0}
    writeJson(200, rsp, rspMsg)

    // ── Background: enrich, discover episodes, and schedule ──
    // These operations involve slow provider API calls. Running them in the
    // background lets the UI return immediately (< 300 ms) while the server
    // populates the dashboard data asynchronously.
    void (async () => {
      try {
        // Clean up any stale episodes from a previous tracking of the same
        // show (e.g. if the user untracked and re-tracked without the
        // CleanupWorker running in between).
        await new EpisodeRepository(storage)
          .deleteByShowId(trackedShow.show.id)
          .catch(() => {})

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
          if (!freshShow.timezone)
            freshShow.timezone = trackedShow.show.timezone
          if (!freshShow.externalLinks?.length)
            freshShow.externalLinks = trackedShow.show.externalLinks
          if (!freshShow.streamingLinks?.length)
            freshShow.streamingLinks = trackedShow.show.streamingLinks
          if (!freshShow.writers?.length)
            freshShow.writers = trackedShow.show.writers
          if (!freshShow.directors?.length)
            freshShow.directors = trackedShow.show.directors
          freshShow.title = decodeHtmlEntities(freshShow.title)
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

      const episodeWorker = new EpisodeWorker(storage)
      try {
        const posts =
          await episodeWorker.discoverNewEpisodesForShow(trackedShow)
        console.log(
          `[shows] Tracked "${trackedShow.show.title}": ${posts.length} episodes scheduled`,
        )
        if (posts.length > 0) {
          const scheduleService = new ScheduleService(storage)
          scheduleService.setRedditPostService(new RedditPostService())
          await scheduleService.processScheduleTick([trackedShow])
        }
      } catch (err) {
        console.error(
          '[shows] Background episode discovery failed (scheduler will retry):',
          err,
        )
      }
    })()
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
        title: decodeHtmlEntities(t.show.title),
        year: t.show.year,
        imageUrl: await imageUploader.uploadIfExternal(t.show.imageUrl),
        network: t.show.network,
        isActive: t.isActive,
        isComplete: t.isComplete ?? false,
        season: t.season ?? 1,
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

    // Look up the tracked show before deleting it so we can clean up
    // episodes, posts, and the show record itself.
    const raw = await storage.get(`tracked:${body.id}`)
    const tracked = raw ? (JSON.parse(raw) as TrackedShow) : null

    // Cancel all pending/scheduled posts AND delete posted post records
    // for this show. Posted records must also be removed — otherwise
    // re-tracking the same show creates duplicate storage entries.
    const scheduleService = new ScheduleService(storage)
    const cancelled = await scheduleService.cancelPendingPosts(body.id)
    const postRepo = new PostRepository(storage)
    const allPosts = await postRepo.getByTrackedShowId(body.id)
    let deletedPosts = 0
    for (const p of allPosts) {
      await postRepo.delete(p.id).catch(() => {})
      deletedPosts++
    }
    console.log(
      `[shows] Untracked ${body.id}: cancelled ${cancelled} pending/scheduled, deleted ${deletedPosts} total post records`,
    )

    // Audit log
    void logAudit(body.subreddit || 'unknown', {
      action: 'untrack_show',
      detail: `Untracked "${tracked?.show?.title ?? body.id}" (cancelled ${cancelled} posts)`,
      targetIds: [body.id],
    })

    // Clean up episodes so they don't persist as orphans and cause
    // confusion when the show is re-tracked later.
    if (tracked?.show?.id) {
      await new EpisodeRepository(storage)
        .deleteByShowId(tracked.show.id)
        .catch(() => {})
    }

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
    void logAudit(body.subreddit || 'unknown', {
      action: 'delete_show',
      detail: `Deleted "${tracked.show.title}" (deleted ${deleted} Reddit posts, cancelled ${cancelled} pending)`,
      targetIds: [body.id],
    })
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
            title: decodeHtmlEntities(t.show.title),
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
          extraImageUrl: t.extraImageUrl ?? '',
          stickyPosition: t.stickyPosition ?? null,
          stickyDurationMinutes: t.stickyDurationMinutes ?? null,
          isComplete: t.isComplete ?? false,
          hubPostId: t.hubPostId ?? null,
          bodyTemplateOverride: t.bodyTemplateOverride ?? '',
          subreddit: t.subreddit,
          timezone: t.show.timezone ?? null,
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
      bodyTemplateOverride?: string
      postLeadTimeMinutes?: number
      flairTemplateId?: string
      flairText?: string
      backfillAiredEpisodes?: boolean
      spoilerSynopsis?: boolean
      extraImageUrl?: string | null
      /** File-picker upload (base64 data URL) — uploaded, then stored as the URL. */
      extraImageData?: string | null
      titleSeason?: number | null
      stickyPosition?: number | null
      stickyDurationMinutes?: number | null
      isComplete?: boolean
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
    // null/empty string clears the body template override (revert to global default).
    if (body.bodyTemplateOverride !== undefined)
      t.bodyTemplateOverride = body.bodyTemplateOverride || undefined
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
    // Empty string clears the extra picture (revert to artwork-only posts).
    // A fresh upload replaces it — the stored value is always a plain URL.
    if (body.extraImageData) {
      const uploaded = await new ImageUploadService(storage).uploadFromDataUrl(
        body.extraImageData,
      )
      if (!uploaded) {
        writeJson(
          422,
          {
            error:
              'The extra picture could not be uploaded to Reddit. Please try a different file.',
            status: 422,
          },
          rspMsg,
        )
        return
      }
      t.extraImageUrl = uploaded
    } else if (body.extraImageUrl !== undefined)
      // null (no extra picture) clears it; `.trim()` would throw on null.
      t.extraImageUrl = body.extraImageUrl?.trim() || undefined
    // null clears the override (revert to the episode's real season).
    if (body.titleSeason !== undefined)
      t.titleSeason = body.titleSeason ?? undefined
    // null clears the override (revert to the global sticky defaults). The
    // slot is clamped to 1-4; the duration is clamped to >= 0 (0 = never pin).
    if (body.stickyPosition !== undefined) {
      const p = body.stickyPosition
      t.stickyPosition =
        p === null || p === undefined
          ? undefined
          : (Math.min(4, Math.max(1, Math.round(p))) as 1 | 2 | 3 | 4)
    }
    if (body.stickyDurationMinutes !== undefined) {
      const d = body.stickyDurationMinutes
      t.stickyDurationMinutes =
        d === null || d === undefined ? undefined : Math.max(0, Math.round(d))
    }
    if (body.isComplete !== undefined) t.isComplete = body.isComplete
    t.updatedAt = new Date()
    await storage.set(`tracked:${body.trackedId}`, JSON.stringify(t))

    // If the post offset changed, move already-scheduled posts to the new time
    // so the countdown (derived from the current offset) matches the actual
    // stored post time — otherwise the UI can say "Post is live" before the
    // thread exists. Pending posts pick up the new offset on transition, so
    // only 'scheduled' posts need touching. Best-effort.
    if (body.postLeadTimeMinutes !== undefined) {
      try {
        await rescheduleScheduledPostsForOffset(
          body.trackedId,
          body.postLeadTimeMinutes,
        )
      } catch (err) {
        console.error(
          `[shows] Reschedule after offset change failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        )
      }
    }

    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Update show settings failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** Recompute scheduledAt for a show's 'scheduled' posts after its post offset
 *  changed, keeping the stored post time in sync with the countdown forecast.
 *  Only touches 'scheduled' posts without a redditPostId (pending posts carry
 *  the air date and apply the new offset when they transition). */
async function rescheduleScheduledPostsForOffset(
  trackedShowId: string,
  offsetMinutes: number,
): Promise<number> {
  const postRepo = new PostRepository(storage)
  const episodeRepo = new EpisodeRepository(storage)
  const posts = await postRepo.getByTrackedShowId(trackedShowId)
  let updated = 0
  for (const post of posts) {
    if (post.status !== 'scheduled' || post.redditPostId) continue
    const episode = await episodeRepo.getById(post.episodeId)
    if (!episode) continue
    let airMs: number | null = null
    if (episode.airDateTimeUtc) {
      airMs = Date.parse(episode.airDateTimeUtc)
    } else if (episode.airDate) {
      const ms = Date.parse(
        episode.airTime
          ? `${episode.airDate}T${episode.airTime}`
          : episode.airDate,
      )
      if (Number.isFinite(ms)) airMs = ms
    }
    if (airMs === null) continue
    const newScheduledAt = new Date(
      airMs - offsetMinutes * 60_000,
    ).toISOString()
    if (post.scheduledAt === newScheduledAt) continue
    post.scheduledAt = newScheduledAt
    post.updatedAt = new Date()
    await postRepo.save(post)
    updated++
    console.log(
      `[shows] RESCHEDULED (offset change): id="${post.id}" ` +
        `postAt="${newScheduledAt}" offsetMin=${offsetMinutes}`,
    )
  }
  return updated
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

/** POST /api/v1/shows/set-complete — mark a tracked show as complete or active. */
export async function handleSetComplete(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{trackedId: string; isComplete: boolean}>(
      reqMsg,
    )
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
    t.isComplete = body.isComplete
    t.updatedAt = new Date()
    await storage.set(`tracked:${body.trackedId}`, JSON.stringify(t))
    console.log(
      `[shows] Show "${t.show.title}" marked as ${body.isComplete ? 'complete' : 'active'}`,
    )
    writeJson(200, {success: true as const}, rspMsg)
  } catch (err) {
    const msg = `Set complete failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

// ─── Data Export / Import ─────────────────────────────────────────────

import {
  type ExportData,
  exportData,
  importData,
} from '../../utils/dataExportImport.ts'

/** GET /api/v1/shows/export — export all tracked shows + settings as JSON. */
export async function handleExportData(
  _reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const sub = (await reddit.getCurrentSubreddit()).name
    const data = await exportData(storage, sub)
    writeJson(
      200,
      {success: true, data: data as unknown as PartialJsonValue},
      rspMsg,
    )
  } catch (err) {
    const msg = `Export failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

/** POST /api/v1/shows/import — import data from a previous export. */
export async function handleImportData(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<{data: ExportData; targetSubreddit?: string}>(
      reqMsg,
    )
    if (!body.data) {
      writeJson(400, {error: 'Missing import data', status: 400}, rspMsg)
      return
    }
    const result = await importData(storage, body.data, body.targetSubreddit)
    writeJson(200, {success: true, ...result}, rspMsg)
  } catch (err) {
    const msg = `Import failed: ${err instanceof Error ? err.message : String(err)}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}
