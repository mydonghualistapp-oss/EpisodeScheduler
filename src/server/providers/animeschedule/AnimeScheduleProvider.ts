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
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'

const ANIMESCHEDULE_BASE_URL = 'https://animeschedule.net/api/v3'
const ANIMESCHEDULE_IMAGE_BASE = 'https://img.animeschedule.net/production/assets/public/img/'
const TIMETABLE_CACHE_TTL_MS = 15 * 60 * 1000 // 15 min — matches the app's own schedule tick interval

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
  createdAt?: string | null
  imageVersionRoute?: string | null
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
      throw new Error('AnimeScheduleProvider requires an API token (Authorization: Bearer <token>)')
    }
    this.apiToken = apiToken
  }

  private authHeaders(): Record<string, string> {
    return {Authorization: `Bearer ${this.apiToken}`, Accept: 'application/json'}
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

    if (this.rateLimitRemaining !== null && this.rateLimitRemaining <= AnimeScheduleProvider.LOW_HEADROOM_THRESHOLD) {
      const resetIn = this.rateLimitResetAt ? Math.max(0, this.rateLimitResetAt - Math.floor(Date.now() / 1000)) : null
      console.error(
        `AnimeSchedule rate limit headroom low: ${this.rateLimitRemaining}/${this.rateLimitLimit ?? '?'} remaining` +
          (resetIn !== null ? ` (resets in ${resetIn}s)` : ''),
      )
    }
  }

  /** Current rate-limit state, for surfacing in the Dev Panel. */
  getRateLimitStatus(): {remaining: number | null; limit: number | null; resetAt: number | null} {
    return {remaining: this.rateLimitRemaining, limit: this.rateLimitLimit, resetAt: this.rateLimitResetAt}
  }

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    const url = `${this.baseUrl}/anime?q=${encodeURIComponent(query)}`
    const response = await fetch(url, {headers: this.authHeaders(), signal: AbortSignal.timeout(10_000)})
    this.trackRateLimit(response)

    if (response.status === 429) {
      const reset = response.headers.get('x-ratelimit-reset')
      console.error(`AnimeSchedule rate limited${reset ? ` (resets at ${reset})` : ''}`)
      return []
    }
    if (!response.ok) {
      console.error(`AnimeSchedule search failed: ${response.status}`)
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
    const response = await fetch(url, {headers: this.authHeaders(), signal: AbortSignal.timeout(10_000)})
    this.trackRateLimit(response)
    if (!response.ok) return null
    const raw = (await response.json()) as AnimeScheduleAnime
    const donghuaMap = await this.getDonghuaMap()
    return this.mapAnimeToShow(raw, donghuaMap.get(raw.route))
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    // The plain Anime object only exposes a total episode count, not a
    // per-episode air-date history. The Timetable object has a single
    // "current" episodeDate/episodeNumber, not a full back-catalog either.
    // So this returns the one currently-relevant episode (useful for
    // "next episode airing"), not full history — TVMaze remains the
    // better source for full episode-by-episode history where available.
    const timetableEntry = await this.findInTimetable(showExternalId)
    if (!timetableEntry?.episodeDate) return []

    // TEMPORARY DEBUG — verify dedup and aired-projecting behavior.
    // Remove after confirming no more duplicates.
    console.log('[AnimeSchedule DEBUG] timetable input:', JSON.stringify({
      showExternalId,
      title: timetableEntry.title,
      route: timetableEntry.route,
      episodeNumber: timetableEntry.episodeNumber,
      episodes: timetableEntry.episodes,
      airingStatus: timetableEntry.airingStatus,
      episodeDate: timetableEntry.episodeDate,
    }))

    // If the API doesn't provide an episode number, we can't build a
    // stable dedup key — don't generate garbage (S1E1 for Ep 150+).
    if (timetableEntry.episodeNumber == null) {
      console.log('[AnimeSchedule DEBUG] SKIP: episodeNumber is null', JSON.stringify({
        show: showExternalId,
        route: timetableEntry.route,
        reason: 'AnimeSchedule cannot provide a reliable episode identity.',
      }))
      return []
    }

    let airDateTime = new Date(timetableEntry.episodeDate)
    let episodeNumber = timetableEntry.episodeNumber
    let projected = false

    // If the current timetable entry has already aired, project the NEXT
    // episode (+7 days, +1 ep). AnimeSchedule's website computes this
    // client-side as leadingAiredEpisode + 1 with air date +7 days from
    // the last aired timestamp — we replicate that heuristic here.
    //
    // Known limitation: delayed/irregular schedules (hiatus weeks, split
    // cours, irregular releases) won't be corrected by +7/+1. The site
    // uses a subtractedEpisode attribute (visible in HTML data-attrs)
    // to adjust for this — but the /timetables API response does not
    // appear to expose an equivalent field.
    if (timetableEntry.airingStatus === 'aired') {
      console.log('[AnimeSchedule DEBUG] PROJECTING AIRED EPISODE:', JSON.stringify({
        show: showExternalId,
        airedEpisode: episodeNumber,
        airedDate: timetableEntry.episodeDate,
        projection: '+1 episode / +7 days',
      }))
      airDateTime = new Date(airDateTime.getTime() + 7 * 86_400_000)
      episodeNumber = episodeNumber + 1
      projected = true
    }

    const extId = `${showExternalId}-${episodeNumber}`

    console.log('[AnimeSchedule DEBUG] FINAL EPISODE:', JSON.stringify({
      show: showExternalId,
      season: 1,
      episode: episodeNumber,
      externalId: extId,
      airDateTime: airDateTime.toISOString(),
      status: airDateTime <= new Date() ? 'aired' : 'upcoming',
      projected,
    }))
    return [
      {
        id: `animeschedule-ep-${extId}`,
        showId: showExternalId,
        externalId: extId,
        seasonNumber: 1,
        episodeNumber: episodeNumber!,
        title: timetableEntry.title,
        airDate: toISODate(airDateTime),
        airTime: toISOTime(airDateTime),
        isAired: airDateTime <= new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]
  }

  async getSchedule(date: string): Promise<Episode[]> {
    // /timetables/{airType} returns a WEEK's worth of timetable anime, not
    // filtered by a specific date param — so we fetch the week and filter
    // client-side to the requested date.
    const timetable = await this.fetchTimetable('sub')
    const targetDate = date // 'YYYY-MM-DD'

    return timetable
      .filter((t) => t.episodeDate?.startsWith(targetDate))
      .map((t) => {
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
  private donghuaCacheRebuildPromise: Promise<Map<string, boolean>> | null = null

  /** Fetch (and cache) route -> donghua flag from the current timetable. */
  private async getDonghuaMap(): Promise<Map<string, boolean>> {
    const now = Date.now()
    if (this.donghuaCache && now - this.donghuaCacheFetchedAt < TIMETABLE_CACHE_TTL_MS) {
      return this.donghuaCache
    }

    if (this.donghuaCacheRebuildPromise) {
      return this.donghuaCacheRebuildPromise
    }

    this.donghuaCacheRebuildPromise = (async () => {
      const map = new Map<string, boolean>()
      try {
        // Fetch all three air types so the cache covers as much as possible.
        const results = await Promise.all([this.fetchTimetable('sub'), this.fetchTimetable('raw'), this.fetchTimetable('dub')])
        for (const list of results) {
          for (const entry of list) {
            map.set(entry.route, entry.donghua)
          }
        }
      } catch (err) {
        console.error('AnimeSchedule: failed to build donghua cache from timetable:', err)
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

  private async fetchTimetable(airType: 'raw' | 'sub' | 'dub'): Promise<AnimeScheduleTimetableAnime[]> {
    const url = `${this.baseUrl}/timetables/${airType}`
    const response = await fetch(url, {headers: this.authHeaders(), signal: AbortSignal.timeout(10_000)})
    this.trackRateLimit(response)
    if (!response.ok) {
      console.error(`AnimeSchedule timetable fetch failed (${airType}): ${response.status}`)
      return []
    }
    const data = (await response.json()) as AnimeScheduleTimetableAnime[] | {anime: AnimeScheduleTimetableAnime[]}
    // Response shape (bare array vs {anime: [...]}) isn't confirmed for this
    // endpoint specifically — handle both defensively.
    return Array.isArray(data) ? data : (data.anime ?? [])
  }

  private async findInTimetable(route: string): Promise<AnimeScheduleTimetableAnime | undefined> {
    const [sub, raw, dub] = await Promise.all([this.fetchTimetable('sub'), this.fetchTimetable('raw'), this.fetchTimetable('dub')])
    return [...sub, ...raw, ...dub].find((t) => t.route === route)
  }

  /** Map a plain Anime object to our internal Show model. */
  private mapAnimeToShow(a: AnimeScheduleAnime, knownDonghua: boolean | undefined): Show {
    const title = a.names?.english ?? a.title ?? a.names?.romaji ?? a.names?.native ?? 'Unknown'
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
      imageUrl: a.imageVersionRoute ? `${ANIMESCHEDULE_IMAGE_BASE}${a.imageVersionRoute}` : undefined,
      summary: a.description ? this.stripHtml(a.description) : undefined,
      network: a.mediaTypes?.[0]?.name,
      status: a.status ?? undefined,
      genres: a.genres?.length ? a.genres.map((g) => g.name) : undefined,
      language: isDonghua ? 'zh' : 'ja',
      type: isDonghua ? 'donghua' : 'anime',
      source: 'AnimeSchedule',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  private stripHtml(html: string): string {
    return html.replace(/<[^>]*>/g, '').trim()
  }
}