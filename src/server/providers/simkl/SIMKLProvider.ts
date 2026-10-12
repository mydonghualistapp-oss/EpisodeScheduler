/**
 * SIMKL provider implementation.
 * Tertiary source for anime/donghua metadata.
 *
 * SIMKL API docs: https://api.simkl.com
 * Base URL: https://api.simkl.com
 *
 * Endpoints:
 *   GET /search/anime?q={query}        — Search anime
 *   GET /anime/{id}?extended=full      — Show details
 *   GET /anime/episodes/{id}           — Episode list
 *
 * Auth: client_id URL param (required); Bearer token optional
 */

import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import {serverConfig} from '../../config/index.ts'
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'

/** Daily request counter for SIMKL API. The free tier allows 1,000 req/day.
 * Track requests and stop before hitting the limit. */
let dailyRequestCount = 0
let dailyRequestDate = ''
const DAILY_REQUEST_LIMIT = 900 // leave 100 buffer for 1,000 limit

export function trackSimklRequest(): boolean {
  const today = new Date().toISOString().slice(0, 10)
  if (dailyRequestDate !== today) {
    dailyRequestDate = today
    dailyRequestCount = 0
  }
  dailyRequestCount++
  if (dailyRequestCount > DAILY_REQUEST_LIMIT) {
    console.warn(
      `[SIMKL] Daily request limit reached (${dailyRequestCount}/${DAILY_REQUEST_LIMIT}) — skipping`,
    )
    return false
  }
  return true
}

const DEBUG = serverConfig.simklDebug
function debugLog(...args: unknown[]): void {
  if (DEBUG) console.log('[SIMKL DEBUG]', ...args)
}

const SIMKL_BASE_URL = 'https://api.simkl.com'

// ── SIMKL API response types ─────────────────────────────────

interface SimklSearchItem {
  /** Top-level SIMKL ID — present on some responses (e.g. detail). */
  simkl_id?: number
  /** Nested IDs — search items nest simkl_id here instead of top-level. */
  ids?: {simkl_id: number; slug?: string; tmdb?: string}
  /** Primary title as returned by SIMKL (often romanized/Chinese, e.g. "Du Shi Gu Xian Yi"). */
  title: string
  /** English title when available (e.g. "Urban Miracle Doctor") — preferred for display/search. */
  title_en?: string
  year: number
  poster: string
  type?: string
  anime_type?: string
  status?: string
  /** ISO 3166-1 alpha-2 country code (e.g. "CN", "JP", "US") — when present. */
  country?: string
}

/**
 * Best-effort map of the show's home country to its most likely primary
 * broadcast IANA timezone — shared util, also used by the AniList provider.
 */
import {countryToTimezone} from '../../utils/countryToTimezone.ts'

/** Resolve the SIMKL numeric ID from either shape (top-level or nested `ids`). */
function resolveSimklId(item: SimklSearchItem): number | undefined {
  return item.simkl_id ?? item.ids?.simkl_id
}

interface SimklSearchResponse {
  data: SimklSearchItem[]
}

/** SIMKL returns a bare array from /search/anime — not `{data: [...]}`. Keep the
 *  object shape for safety in case SIMKL ever changes, but handle both. */
type SimklSearchBody = SimklSearchResponse | SimklSearchItem[]

interface SimklAnimeDetail {
  /** Top-level SIMKL ID — used by SIMKL historically; some responses omit it. */
  simkl_id?: number
  title: string
  /** English title — the detail endpoint returns it as `en_title` (NOT `title_en`). */
  title_en?: string
  en_title?: string
  /** Nested ID block — current detail responses put the numeric ID here as
   *  `ids.simkl` (and search items used `ids.simkl_id`). Accept all shapes. */
  ids?: {simkl?: number; simkl_id?: number; slug?: string}
  year: number
  poster: string
  status?: string
  total_episodes?: number
  anime_type?: string
  genres?: string[]
  overview?: string
  country?: string
  network?: string
  /** Animation studios, e.g. [{name: "Shenman Entertainment"}]. */
  studios?: {name: string}[]
  /** Production companies / producers. Not always present in the API. */
  producers?: {name: string}[]
}

/** Resolve the numeric SIMKL ID from a detail response — SIMKL has shipped both
 *  a top-level `simkl_id` and the nested `ids.simkl` / `ids.simkl_id` shapes. */
function resolveDetailSimklId(d: SimklAnimeDetail): number | undefined {
  return typeof d.simkl_id === 'number'
    ? d.simkl_id
    : (d.ids?.simkl ?? d.ids?.simkl_id)
}

interface SimklEpisode {
  episode: number
  title: string
  aired: boolean
  date?: string | null
  type?: string
  ids: {simkl_id: number}
  tvdb?: {season: number; episode: number}
}

// ── Provider ─────────────────────────────────────────────────

export class SIMKLProvider implements IEpisodeProvider {
  readonly name = 'SIMKL'
  readonly clientId: string
  private apiToken: string | null

  constructor(clientId: string) {
    if (!clientId) throw new Error('SIMKLProvider requires a client_id')
    this.clientId = clientId
    this.apiToken = null
  }

  setApiToken(token: string): void {
    this.apiToken = token
  }

  private buildUrl(path: string): string {
    const sep = path.includes('?') ? '&' : '?'
    return `${SIMKL_BASE_URL}${path}${sep}client_id=${encodeURIComponent(this.clientId)}&app-name=episodescheduler&app-version=1.0`
  }

  private authHeaders(): Record<string, string> {
    const h: Record<string, string> = {Accept: 'application/json'}
    if (this.apiToken) h.Authorization = `Bearer ${this.apiToken}`
    return h
  }

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    if (!trackSimklRequest()) return []
    debugLog('Search query:', query)
    // extended=full adds `status` (and more) to each search hit so the
    // SearchService can filter out ended/cancelled shows.
    const url = this.buildUrl(
      `/search/anime?q=${encodeURIComponent(query)}&extended=full`,
    )
    const r = await fetch(url, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(10_000),
    })
    if (r.status === 429) {
      console.warn('[SIMKL] Rate limited (429) — daily counter set to limit')
      dailyRequestCount = DAILY_REQUEST_LIMIT + 1
      return []
    }
    if (!r.ok) {
      console.error(`SIMKL search failed: ${r.status}`)
      return []
    }
    const json = (await r.json()) as SimklSearchBody
    // SIMKL returns a bare array from /search/anime. Support the array shape
    // directly (and the `{data: [...]}` shape defensively).
    const items = Array.isArray(json) ? json : (json.data ?? [])
    debugLog('Search result count:', items.length)
    const results: ProviderSearchResult[] = []
    items.forEach((item, idx) => {
      const simklId = resolveSimklId(item)
      if (idx < 3)
        debugLog(
          'Candidate:',
          JSON.stringify({
            title: item.title,
            simklId,
            year: item.year,
            type: item.type ?? item.anime_type,
            status: item.status,
          }),
        )
      if (simklId === undefined) {
        console.warn(
          `[SIMKL] Skipping search result without an ID: "${item.title}"`,
        )
        return
      }
      debugLog('Selected show:', item.title)
      debugLog('SIMKL show ID:', simklId)
      results.push({
        show: this.mapItemToShow(item, simklId),
        confidence: Math.max(0.4, 1 - idx * 0.07),
      })
    })
    return results
  }

  async getShow(externalId: string): Promise<Show | null> {
    if (!trackSimklRequest()) return null
    const url = this.buildUrl(`/anime/${externalId}?extended=full`)
    const r = await fetch(url, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(10_000),
    })
    if (r.status === 429) {
      console.warn(
        '[SIMKL] Rate limited on getShow (429) — daily counter set to limit',
      )
      dailyRequestCount = DAILY_REQUEST_LIMIT + 1
      return null
    }
    if (!r.ok) return null
    const detail = (await r.json()) as SimklAnimeDetail
    // SIMKL returns HTTP 200 with a generic trending/related listing when the
    // requested id is not a real show (e.g. externalId = "undefined" after a
    // corrupted show id). That body has no title/simkl id — never let it be
    // turned into a Show, otherwise it would overwrite a valid tracked show.
    // Accept both ID shapes SIMKL has shipped (top-level `simkl_id` and
    // nested `ids.simkl` / `ids.simkl_id`).
    const simklId = resolveDetailSimklId(detail)
    if (!detail || typeof simklId !== 'number' || !detail.title) {
      console.warn(
        `[SIMKL] getShow(${externalId}) returned an invalid detail — treating as not found`,
      )
      return null
    }
    return this.mapDetailToShow(detail, simklId)
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    if (!trackSimklRequest()) return []
    debugLog('Fetching episodes for show ID:', showExternalId)
    const url = this.buildUrl(`/anime/episodes/${showExternalId}`)
    const r = await fetch(url, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(15_000),
    })
    if (r.status === 429) {
      console.warn(
        `[SIMKL] Rate limited on getEpisodes (429) for ${showExternalId} — daily counter set to limit`,
      )
      dailyRequestCount = DAILY_REQUEST_LIMIT + 1
      return []
    }
    if (!r.ok) {
      console.error(`SIMKL episodes failed (${r.status}) for ${showExternalId}`)
      return []
    }
    const rawEps = (await r.json()) as SimklEpisode[]
    if (!Array.isArray(rawEps)) return []

    debugLog('Episode count:', rawEps.length)
    const now = new Date()
    const upcoming = rawEps.filter(e => !e.aired)
    if (upcoming.length > 0) {
      debugLog(
        'Upcoming episode(s):',
        JSON.stringify(
          upcoming.map(e => ({
            season: e.tvdb?.season,
            episode: e.episode,
            title: e.title,
            airDate: e.date,
            simklId: e.ids.simkl_id,
          })),
        ),
      )
    }

    return rawEps.map(raw => {
      const seasonNumber = raw.tvdb?.season ?? 1
      const episodeNumber = raw.tvdb?.episode ?? raw.episode
      const airDate = raw.date ?? ''

      // SIMKL's `date` is "YYYY-MM-DDTHH:MM:SS±HH:MM".  Many donghua entries
      // carry a midnight placeholder (e.g. "2026-06-25T00:00:00+09:00") that
      // does NOT represent a real airtime — it's filler for date-only data.
      //
      // We need to detect the placeholder for the isAired calculation below,
      // but we deliberately do NOT read SIMKL's time component for airTime/
      // airDateTimeUtc — the show's weeklyAirSlot (from AnimeSchedule) is
      // now the sole authority for time-of-day.  SIMKL is authoritative for
      // calendar DATE (day-level) and the `aired` flag only.
      const timePart = airDate.length >= 16 ? airDate.slice(11, 16) : ''
      const isMidnightPlaceholder =
        /^\d{2}:\d{2}$/.test(timePart) && timePart === '00:00'

      const isAired =
        raw.aired ||
        (airDate && !isMidnightPlaceholder ? new Date(airDate) <= now : false)

      // Log when a midnight placeholder would have flipped isAired early —
      // confirms SIMKL's own `aired` flag is the authority for placeholders.
      if (isMidnightPlaceholder && !raw.aired && new Date(airDate) <= now) {
        console.log(
          `[SIMKL] S${seasonNumber}E${episodeNumber} midnight placeholder (${airDate}) ` +
            `ignored for isAired — keeping isAired=false per SIMKL's aired flag`,
        )
      }

      const externalId = raw.ids?.simkl_id
        ? String(raw.ids.simkl_id)
        : `simkl-${showExternalId}-${seasonNumber}-${episodeNumber}`

      // Do NOT read SIMKL's time-of-day — weeklyAirSlot from AnimeSchedule
      // is the sole authority.  Leave airTime/airDateTimeUtc unset so the
      // caller's enrichment (applyWeeklySlotToEpisodes) fills them in.
      const airTime: string | undefined = undefined
      const airDateTimeUtc: string | undefined = undefined

      if (DEBUG) {
        debugLog('Episode season/number:', `S${seasonNumber}E${episodeNumber}`)
        debugLog('Episode title:', raw.title)
        debugLog('Episode air date:', airDate || 'N/A')
        debugLog('Episode air time:', airTime ?? '(none)')
        debugLog('Episode status:', isAired ? 'aired' : 'upcoming')
        debugLog('Generated externalId:', externalId)
      }

      return {
        id: `simkl-ep-${externalId}`,
        showId: showExternalId,
        externalId,
        seasonNumber,
        episodeNumber,
        title: raw.title ?? `Episode ${raw.episode}`,
        airDate,
        airTime,
        airDateTimeUtc,
        isAired,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
  }

  async getSchedule(_date: string): Promise<Episode[]> {
    return []
  }

  async isAvailable(): Promise<boolean> {
    try {
      const r = await fetch(this.buildUrl('/search/anime?q=test'), {
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(5_000),
      })
      return r.ok
    } catch {
      return false
    }
  }

  private mapItemToShow(item: SimklSearchItem, simklId: number): Show {
    return {
      id: `simkl-${simklId}`,
      externalId: String(simklId),
      title: item.title_en ?? item.title,
      year: item.year || 0,
      imageUrl: item.poster
        ? `https://simkl.in/posters/${item.poster}_m.jpg`
        : undefined,
      timezone: countryToTimezone(item.country),
      status: item.status ?? undefined,
      type: (item.type ?? item.anime_type)?.toLowerCase(),
      simklId,
      source: 'SIMKL',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  private mapDetailToShow(d: SimklAnimeDetail, simklId: number): Show {
    return {
      id: `simkl-${simklId}`,
      externalId: String(simklId),
      // The detail endpoint returns the English title as `en_title` (the search
      // endpoint uses `title_en`) — accept both, then fall back to the raw title.
      title: d.en_title ?? d.title_en ?? d.title,
      year: d.year || 0,
      imageUrl: d.poster
        ? `https://simkl.in/posters/${d.poster}_m.jpg`
        : undefined,
      summary: d.overview,
      network: d.network,
      timezone: countryToTimezone(d.country),
      status: d.status ?? undefined,
      genres: d.genres?.length ? d.genres : undefined,
      studios: d.studios?.length ? d.studios.map(s => s.name) : undefined,
      producers: d.producers?.length ? d.producers.map(p => p.name) : undefined,
      language: d.country?.toLowerCase(),
      type: d.anime_type?.toLowerCase(),
      simklId,
      source: 'SIMKL',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }
}
