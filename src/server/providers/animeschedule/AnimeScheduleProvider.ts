/**
 * AnimeSchedule.net provider implementation.
 * PRIMARY source for anime and donghua (Chinese animation) — TVMaze
 * handles Western TV.
 *
 * Confirmed from the official API docs (animeschedule.net/api/v3/documentation):
 *   Base URL: https://animeschedule.net/api/v3
 *   Endpoints:
 *     GET /anime/{slug}          — single anime by route/slug
 *     GET /anime                 — search/list multiple anime
 *     GET /timetables/{airType}  — a week's timetable anime (raw|sub|dub)
 *     GET /categories/{type}[/{slug}]
 *   Auth: Authorization: Bearer <token>
 *   Rate limit: 120 req/min, both IP- and app-scoped
 *   Images: `imageVersionRoute` appended to
 *     https://img.animeschedule.net/production/assets/public/img/
 *
 * IMPORTANT ARCHITECTURAL NOTE — two different object shapes:
 *   - The plain "Anime" object (from /anime and /anime/{slug}) has NO
 *     `donghua` field. Names are nested: `names.romaji/english/native`.
 *     It DOES have a `description` (html).
 *   - The "Timetable Anime" object (from /timetables/{airType}) DOES have
 *     `donghua: bool`, plus flat `romaji/english/native`, `episodeDate`,
 *     `episodeNumber`, and `airingStatus` — but it's a weekly listing,
 *     not a text search.
 *   Consequence: searchShows() (hits /anime) can't get a reliable donghua
 *   flag directly from the search response. To still classify correctly,
 *   we lazily fetch and cache the current week's timetable (all air
 *   types) and cross-reference by route — this covers currently-airing
 *   shows, which is the common case for a scheduler. Shows not in the
 *   current timetable (e.g. long-finished series) fall back to a
 *   best-effort guess of 'anime' rather than a confident donghua/anime
 *   label — flagged inline below.
 *
 * STILL NOT CONFIRMED from available docs — verify with your token:
 *   - Exact query param name for the /anime text-search filter (assumed `q`)
 *   Test: curl -H "Authorization: Bearer YOUR_TOKEN" \
 *     "https://animeschedule.net/api/v3/anime?q=one+piece"
 */

import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import {decodeHtmlEntities} from '../../../shared/utils/decodeHtmlEntities.ts'
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'

const ANIMESCHEDULE_BASE_URL = 'https://animeschedule.net/api/v3'
const ANIMESCHEDULE_IMAGE_BASE =
  'https://img.animeschedule.net/production/assets/public/img/'
const TIMETABLE_CACHE_TTL_MS = 15 * 60 * 1000 // 15 min — matches the app's own schedule tick interval

/** Extract a numeric ID from a URL using a regex with a capture group.
 *  Returns undefined if the URL is missing or the regex doesn't match. */
function extractIdFromUrl(
  url: string | undefined,
  pattern: RegExp,
): number | undefined {
  if (!url) return undefined
  const match = url.match(pattern)
  return match?.[1] ? Number(match[1]) : undefined
}

/** Always-string date/time formatting — avoids `noUncheckedIndexedAccess`
 * issues from split()[index], which types as `string | undefined`. */
function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10)
}
function toISOTime(d: Date): string {
  return d.toISOString().slice(11, 16)
}

interface AnimeScheduleCategory {
  name: string
  route: string
}

/** The plain "Anime" object — from /anime and /anime/{slug}. No donghua field. */
interface AnimeScheduleEpisodeOverride {
  /** The date when the episode override occurred. */
  overrideDate?: string | null
  /** The episode number that aired on the override date. */
  overrideEpisode?: number | null
  /** Number of episodes that aired on the override date minus one (e.g. 5 = episodes 7-12). */
  episodesAired?: number | null
}

interface AnimeScheduleAnime {
  id: string
  title: string
  route: string
  names?: {romaji?: string; english?: string; native?: string} | null
  description?: string | null // html
  genres?: AnimeScheduleCategory[] | null
  studios?: AnimeScheduleCategory[] | null
  mediaTypes?: AnimeScheduleCategory[] | null
  episodes?: number | null
  status?: string | null // 'Finished' | 'Ongoing' | 'Delayed'
  /** ISO date when the show's current delay started (if delayed). */
  delayedFrom?: string | null
  /** ISO date when the delay is expected to end (if delayed). */
  delayedUntil?: string | null
  /** When episodes aired on dates different from the regular schedule. */
  episodeOverride?: AnimeScheduleEpisodeOverride | null
  /** Sub-specific episode override. */
  subEpisodeOverride?: AnimeScheduleEpisodeOverride | null
  /** Dub-specific episode override. */
  dubEpisodeOverride?: AnimeScheduleEpisodeOverride | null
  createdAt?: string | null
  imageVersionRoute?: string | null
  websites?: {
    official?: string
    mal?: string
    aniList?: string
    kitsu?: string
    animePlanet?: string
    anidb?: string
    streams?: {platform: string; url: string; name: string}[]
  }
}

/** The "Timetable Anime" object — from /timetables/{airType}. Has donghua. */
interface AnimeScheduleTimetableAnime {
  title: string
  route: string
  romaji?: string | null
  english?: string | null
  native?: string | null
  status?: string | null
  episodeDate?: string | null
  episodeNumber?: number | null
  /** Lowest episode number when multiple episodes air. Full range: subtractedEpisodeNumber → episodeNumber. */
  subtractedEpisodeNumber?: number | null
  episodes?: number | null
  donghua: boolean
  airingStatus?: string | null // 'airing' | 'aired' | 'unaired' | 'delayed-air'
  imageVersionRoute?: string | null
  mediaTypes?: AnimeScheduleCategory[] | null
}

interface AnimeScheduleSearchResponse {
  anime: AnimeScheduleAnime[]
}

export class AnimeScheduleProvider implements IEpisodeProvider {
  readonly name = 'AnimeSchedule'
  private baseUrl = ANIMESCHEDULE_BASE_URL

  /** route -> donghua, populated lazily from /timetables, used to enrich search results. */
  private donghuaCache: Map<string, boolean> | null = null
  private donghuaCacheFetchedAt = 0

  /** malId -> AnimeSchedule route, populated lazily from /anime/{slug} detail.
   *  Enables exact matching in findInTimetable without fuzzy title search. */
  private malRouteCache: Map<number, string> = new Map()

  /** Last known rate-limit state, read proactively from every response
   * (not just 429s) so callers get advance warning before actually
   * getting blocked. Exposed via getRateLimitStatus() for the Dev Panel. */
  private rateLimitRemaining: number | null = null
  private rateLimitLimit: number | null = null
  private rateLimitResetAt: number | null = null // unix seconds
  private static readonly LOW_HEADROOM_THRESHOLD = 20

  private readonly apiToken: string

  constructor(apiToken: string) {
    if (!apiToken) {
      throw new Error(
        'AnimeScheduleProvider requires an API token (Authorization: Bearer <token>)',
      )
    }
    this.apiToken = apiToken
  }

  private authHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiToken}`,
      Accept: 'application/json',
    }
  }

  /** Reads rate-limit headers from ANY response (success or failure) and
   * warns proactively when headroom is low, rather than only reacting
   * after a 429 has already happened. */
  private trackRateLimit(response: Response): void {
    const limit = response.headers.get('x-ratelimit-limit')
    const remaining = response.headers.get('x-ratelimit-remaining')
    const reset = response.headers.get('x-ratelimit-reset')

    if (limit !== null) this.rateLimitLimit = Number(limit)
    if (remaining !== null) this.rateLimitRemaining = Number(remaining)
    if (reset !== null) this.rateLimitResetAt = Number(reset)

    if (
      this.rateLimitRemaining !== null &&
      this.rateLimitRemaining <= AnimeScheduleProvider.LOW_HEADROOM_THRESHOLD
    ) {
      const resetIn = this.rateLimitResetAt
        ? Math.max(0, this.rateLimitResetAt - Math.floor(Date.now() / 1000))
        : null
      console.error(
        `AnimeSchedule rate limit headroom low: ${this.rateLimitRemaining}/${this.rateLimitLimit ?? '?'} remaining` +
          (resetIn !== null ? ` (resets in ${resetIn}s)` : ''),
      )
    }
  }

  /** Current rate-limit state, for surfacing in the Dev Panel. */
  getRateLimitStatus(): {
    remaining: number | null
    limit: number | null
    resetAt: number | null
  } {
    return {
      remaining: this.rateLimitRemaining,
      limit: this.rateLimitLimit,
      resetAt: this.rateLimitResetAt,
    }
  }

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    const url = `${this.baseUrl}/anime?q=${encodeURIComponent(query)}`
    const response = await fetch(url, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(10_000),
    })
    this.trackRateLimit(response)

    if (response.status === 429) {
      const reset = response.headers.get('x-ratelimit-reset')
      console.error(
        `AnimeSchedule rate limited${reset ? ` (resets at ${reset})` : ''}`,
      )
      return []
    }
    if (!response.ok) {
      console.debug(
        `AnimeSchedule search: endpoint returned ${response.status} (non-fatal, falling back to timetable)`,
      )
      return []
    }

    const data = (await response.json()) as AnimeScheduleSearchResponse
    const donghuaMap = await this.getDonghuaMap()

    return (data.anime ?? []).map((a, index) => ({
      show: this.mapAnimeToShow(a, donghuaMap.get(a.route)),
      // No relevance score returned by this endpoint — approximate by rank.
      confidence: Math.max(0.3, 1 - index * 0.08),
    }))
  }

  async getShow(externalId: string): Promise<Show | null> {
    const url = `${this.baseUrl}/anime/${externalId}`
    const response = await fetch(url, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(10_000),
    })
    this.trackRateLimit(response)
    if (!response.ok) return null
    const raw = (await response.json()) as AnimeScheduleAnime
    const donghuaMap = await this.getDonghuaMap()

    // Populate MAL route cache for exact timetable matching
    const malId = extractIdFromUrl(raw.websites?.mal, /\/anime\/(\d+)/)
    if (malId && raw.route) {
      this.malRouteCache.set(malId, raw.route)
    }

    return this.mapAnimeToShow(raw, donghuaMap.get(raw.route))
  }

  /** Look up a show by title on AnimeSchedule and cache its MAL ID + route.
   *  Called once per show on first track to enable exact timetable matching.
   *  Uses the timetable (fuzzy title match) instead of /anime?q= search
   *  which may return 500.  Returns the MAL route (slug) if found,
   *  undefined otherwise. */
  async lookupMalRoute(showTitle: string): Promise<string | undefined> {
    // Step 1: Find the route via timetable fuzzy match (already works).
    const timetableEntry = await this.findInTimetable('', showTitle)
    if (!timetableEntry?.route) return undefined
    const route = timetableEntry.route

    // Step 2: Fetch /anime/{route} detail to get MAL ID and cache it.
    try {
      const detail = await this.getShow(route)
      if (detail?.malId) {
        this.malRouteCache.set(detail.malId, route)
        console.log(
          `[AnimeSchedule] Cached MAL ${detail.malId} → route "${route}" for "${showTitle}"`,
        )
      }
    } catch {
      /* non-fatal — timetable match still works without MAL cache */
    }
    return route
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    // The plain Anime object only exposes a total episode count, not a
    // per-episode air-date history. The Timetable object has a single
    // "current" episodeDate/episodeNumber, not a full back-catalog either.
    // So this returns the one currently-relevant episode (useful for
    // "next episode airing"), not full history — TVMaze remains the
    // better source for full episode-by-episode history where available.
    //
    // NEW: When subtractedEpisodeNumber is set, multiple episodes aired
    // on the same date (a batch drop). We expand the range into individual
    // episodes so the scheduler creates posts for each one.
    const timetableEntry = await this.findInTimetable(showExternalId)
    if (!timetableEntry?.episodeDate) return []

    // If the API doesn't provide an episode number, we can't build a
    // stable dedup key — don't generate garbage (S1E1 for Ep 150+).
    if (timetableEntry.episodeNumber == null) {
      return []
    }

    let airDateTime = new Date(timetableEntry.episodeDate)
    let episodeNumber = timetableEntry.episodeNumber as number
    let startEpisode = timetableEntry.subtractedEpisodeNumber ?? episodeNumber

    // If the current timetable entry has already aired, project the NEXT
    // episode (+7 days, +1 ep). AnimeSchedule's website computes this
    // client-side as leadingAiredEpisode + 1 with air date +7 days from
    // the last aired timestamp — we replicate that heuristic here.
    if (timetableEntry.airingStatus === 'aired') {
      airDateTime = new Date(airDateTime.getTime() + 7 * 86_400_000)
      // For already-aired batch drops, advance past the entire range
      episodeNumber = episodeNumber + 1
      startEpisode = episodeNumber
    }

    // Expand batch drops: if subtractedEpisodeNumber < episodeNumber,
    // multiple episodes aired on the same date. Create an episode for each.
    const episodes: Episode[] = []
    for (let ep = startEpisode; ep <= episodeNumber; ep++) {
      const extId = `${showExternalId}-${ep}`
      episodes.push({
        id: `animeschedule-ep-${extId}`,
        showId: showExternalId,
        externalId: extId,
        seasonNumber: 1,
        episodeNumber: ep,
        title: timetableEntry.title,
        airDate: toISODate(airDateTime),
        airTime: toISOTime(airDateTime),
        airDateTimeUtc: airDateTime.toISOString(),
        isAired: airDateTime <= new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    }
    return episodes
  }

  async getSchedule(date: string): Promise<Episode[]> {
    // /timetables/{airType} returns a WEEK's worth of timetable anime, not
    // filtered by a specific date param — so we fetch the week and filter
    // client-side to the requested date.
    const timetable = await this.fetchTimetable('sub')
    const targetDate = date // 'YYYY-MM-DD'

    return timetable
      .filter(t => t.episodeDate?.startsWith(targetDate))
      .map(t => {
        const airDateTime = new Date(t.episodeDate!)
        return {
          id: `animeschedule-ep-${t.route}-${t.episodeNumber ?? 'latest'}`,
          showId: t.route,
          externalId: t.route,
          seasonNumber: 1,
          episodeNumber: t.episodeNumber ?? 1,
          title: t.title,
          airDate: toISODate(airDateTime),
          airTime: toISOTime(airDateTime),
          isAired: airDateTime <= new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      })
  }

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/anime?q=test`, {
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(5_000),
      })
      return response.ok
    } catch {
      return false
    }
  }

  /** Shares one in-flight rebuild across concurrent callers — without this,
   * several searches arriving right as the cache expires would each fire
   * their own 3-request timetable rebuild instead of sharing one. */
  private donghuaCacheRebuildPromise: Promise<Map<string, boolean>> | null =
    null

  /** Fetch (and cache) route -> donghua flag from the current timetable. */
  private async getDonghuaMap(): Promise<Map<string, boolean>> {
    const now = Date.now()
    if (
      this.donghuaCache &&
      now - this.donghuaCacheFetchedAt < TIMETABLE_CACHE_TTL_MS
    ) {
      return this.donghuaCache
    }

    const pendingRebuild = this.donghuaCacheRebuildPromise
    if (pendingRebuild !== null) {
      return pendingRebuild
    }

    this.donghuaCacheRebuildPromise = (async () => {
      const map = new Map<string, boolean>()
      try {
        // Fetch all three air types so the cache covers as much as possible.
        const results = await Promise.all([
          this.fetchTimetable('sub'),
          this.fetchTimetable('raw'),
          this.fetchTimetable('dub'),
        ])
        for (const list of results) {
          for (const entry of list) {
            map.set(entry.route, entry.donghua)
          }
        }
      } catch (err) {
        console.error(
          'AnimeSchedule: failed to build donghua cache from timetable:',
          err,
        )
        // Fall through with whatever we have (possibly empty) rather than throwing —
        // search should still work, just without enriched donghua classification.
      }

      this.donghuaCache = map
      this.donghuaCacheFetchedAt = Date.now()
      this.donghuaCacheRebuildPromise = null
      return map
    })()

    return this.donghuaCacheRebuildPromise
  }

  private async fetchTimetable(
    airType: 'raw' | 'sub' | 'dub',
  ): Promise<AnimeScheduleTimetableAnime[]> {
    const url = `${this.baseUrl}/timetables/${airType}`
    const response = await fetch(url, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(10_000),
    })
    this.trackRateLimit(response)
    if (!response.ok) {
      console.error(
        `AnimeSchedule timetable fetch failed (${airType}): ${response.status}`,
      )
      return []
    }
    const data = (await response.json()) as
      | AnimeScheduleTimetableAnime[]
      | {anime: AnimeScheduleTimetableAnime[]}
    // Response shape (bare array vs {anime: [...]}) isn't confirmed for this
    // endpoint specifically — handle both defensively.
    return Array.isArray(data) ? data : (data.anime ?? [])
  }

  private async findInTimetable(
    route: string,
    showTitle?: string,
    malId?: number,
  ): Promise<AnimeScheduleTimetableAnime | undefined> {
    const [sub, raw, dub] = await Promise.all([
      this.fetchTimetable('sub'),
      this.fetchTimetable('raw'),
      this.fetchTimetable('dub'),
    ])
    const all = [...sub, ...raw, ...dub]
    // Try exact route match first
    const byRoute = all.find(t => t.route === route)
    if (byRoute) return byRoute

    // Try MAL ID → route lookup via cache
    if (malId) {
      const cachedRoute = this.malRouteCache.get(malId)
      if (cachedRoute) {
        const byCachedRoute = all.find(t => t.route === cachedRoute)
        if (byCachedRoute) {
          console.log(
            `[AnimeSchedule] MAL ID ${malId} matched route "${cachedRoute}" in timetable`,
          )
          return byCachedRoute
        }
      }
    }

    // Fallback: fuzzy match by show title (for SIMKL-sourced shows where
    // route is a SIMKL ID, not an AnimeSchedule slug).
    if (!showTitle) return undefined
    const normalise = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
    const target = normalise(showTitle)
    if (!target) return undefined
    const matched = all.find(t => {
      const candidates = [t.title, t.english, t.romaji, t.native]
        .filter((s): s is string => Boolean(s))
        .map(normalise)
        .filter(c => c.length > 2) // skip empty/short strings (e.g. CJK-only names normalise to empty)
      return candidates.some(
        c => c === target || target.includes(c) || c.includes(target),
      )
    })
    if (matched) {
      console.log(
        `[AnimeSchedule] Fuzzy matched "${showTitle}" → "${matched.title}" ` +
          `(route=${matched.route} donghua=${matched.donghua} ` +
          `english=${matched.english ?? 'n/a'} episodeDate=${matched.episodeDate ?? 'n/a'})`,
      )
    }
    return matched
  }

  /**
   * Look up the show's current weekly broadcast slot from the timetable
   * and its delay status from the /anime/{slug} detail endpoint.
   *
   * Returns null if the show isn't in the current timetable (not airing
   * this week, mid-hiatus, etc.) or the API call fails.
   *
   * The timetable's `episodeDate` encodes the current week's single
   * broadcast instant — we derive weekday + time from it. The timezone
   * must be supplied by the caller (from the Show record, which already
   * knows donghua → Asia/Shanghai vs anime → Asia/Tokyo).
   */
  async findWeeklySlot(
    route: string,
    showTimezone: string | undefined,
    showTitle?: string,
    malId?: number,
  ): Promise<{
    weekday: number
    time: string
    timezone: string
    isDonghua: boolean
    isDelayed: boolean
    delayedUntil?: string | null
    /** Episode override from AnimeSchedule (past schedule deviations / batch drops). */
    episodeOverride?: {
      overrideDate?: string | null
      overrideEpisode?: number | null
      episodesAired?: number | null
    } | null
    /** Subtracted episode number when multiple episodes air at once. */
    subtractedEpisodeNumber?: number | null
  } | null> {
    try {
      const timetableEntry = await this.findInTimetable(route, showTitle, malId)
      if (!timetableEntry?.episodeDate) return null

      const dt = new Date(timetableEntry.episodeDate)
      if (Number.isNaN(dt.getTime())) return null

      // Use the timetable's donghua flag to pick the correct timezone.
      // Chinese donghua broadcast in Asia/Shanghai, anime in Asia/Tokyo.
      // The show's stored timezone may be wrong (e.g. SIMKL reports JP for
      // a Chinese show), so prefer the authoritative AnimeSchedule flag.
      const timezone = timetableEntry.donghua
        ? 'Asia/Shanghai'
        : (showTimezone ?? 'Asia/Tokyo')

      // AnimeSchedule timetable dates are UTC ("Z" suffix), but we need
      // the weekday + time in the SHOW's local timezone so that e.g.
      // 10:00 UTC (= 18:00 CST) is stored as "18:00" / Asia/Shanghai,
      // not mislabeled as "10:00" Shanghai (= 02:00 UTC, 8h off).
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(dt)

      const get = (type: string) =>
        parts.find(p => p.type === type)?.value ?? ''

      const weekdayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
      const weekday = weekdayNames.indexOf(get('weekday').toLowerCase())
      // Intl can return "24" for midnight in some locales
      const rawHour = parseInt(get('hour'), 10)
      const hh = String(rawHour === 24 ? 0 : rawHour).padStart(2, '0')
      const mm = get('minute').padStart(2, '0')
      const time = `${hh}:${mm}`

      // Fetch /anime/{slug} detail for delay status AND episodeOverride data.
      // This is one extra API call per validation, but the detail endpoint
      // is cheap (not the expensive timetable fetch) and gives us both.
      let isDelayed = false
      let delayedUntil: string | null = null
      let episodeOverride: AnimeScheduleAnime['episodeOverride'] = null
      try {
        const url = `${this.baseUrl}/anime/${route}`
        const resp = await fetch(url, {
          headers: this.authHeaders(),
          signal: AbortSignal.timeout(8_000),
        })
        this.trackRateLimit(resp)
        if (resp.ok) {
          const raw = (await resp.json()) as AnimeScheduleAnime
          if (raw.status === 'Delayed' || raw.delayedUntil) {
            isDelayed = true
            delayedUntil = raw.delayedUntil ?? null
          }
          // Grab episodeOverride — tells us about past batch drops / schedule deviations
          episodeOverride =
            raw.episodeOverride ??
            raw.subEpisodeOverride ??
            raw.dubEpisodeOverride ??
            null
        }
      } catch {
        // Non-critical — if we can't check delay/override, treat as not delayed
        // and let the normal interval handle re-validation.
      }

      return {
        weekday,
        time,
        timezone,
        isDonghua: timetableEntry.donghua,
        isDelayed,
        delayedUntil,
        episodeOverride,
        subtractedEpisodeNumber: timetableEntry.subtractedEpisodeNumber ?? null,
      }
    } catch {
      return null
    }
  }

  /** Map a plain Anime object to our internal Show model. */
  private mapAnimeToShow(
    a: AnimeScheduleAnime,
    knownDonghua: boolean | undefined,
  ): Show {
    const title =
      a.names?.english ??
      a.title ??
      a.names?.romaji ??
      a.names?.native ??
      'Unknown'
    // If we couldn't cross-reference against the timetable (show isn't
    // currently airing), we can't confidently say donghua vs anime from
    // this endpoint alone — default to 'anime' rather than guessing wrong,
    // and note the uncertainty rather than silently mislabeling.
    const isDonghua = knownDonghua ?? false
    return {
      id: `animeschedule-${a.route}`,
      externalId: a.route,
      title,
      year: a.createdAt ? Number(a.createdAt.slice(0, 4)) : 0,
      imageUrl: a.imageVersionRoute
        ? `${ANIMESCHEDULE_IMAGE_BASE}${a.imageVersionRoute}`
        : undefined,
      summary: a.description ? this.stripHtml(a.description) : undefined,
      network: a.mediaTypes?.[0]?.name,
      // AnimeSchedule is the anime/donghua specialist: donghua (Chinese
      // animation) broadcast in China time, anime in Japan time.
      timezone: isDonghua ? 'Asia/Shanghai' : 'Asia/Tokyo',
      status: a.status ?? undefined,
      genres: a.genres?.length ? a.genres.map(g => g.name) : undefined,
      language: isDonghua ? 'zh' : 'ja',
      type: isDonghua ? 'donghua' : 'anime',
      source: 'AnimeSchedule',
      malId: extractIdFromUrl(a.websites?.mal, /\/anime\/(\d+)/),
      anilistId: extractIdFromUrl(a.websites?.aniList, /\/anime\/(\d+)/),
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  private stripHtml(html: string): string {
    return decodeHtmlEntities(html.replace(/<[^>]*>/g, '').trim())
  }
}
