/**
 * TVMaze provider implementation — restricted to Western TV shows only.
 * Anime and donghua shows are handled by SMKL as the main provider, then animeschedule and anilist as data enrichers.
 * Filters out non-English language shows to avoid polluting search results.
 *
 * API docs: https://www.tvmaze.com/api
 */

import {TVMAZE_BASE_URL} from '../../../shared/constants/index.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import {decodeHtmlEntities} from '../../../shared/utils/decodeHtmlEntities.ts'
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'

/** Module-level cache for SIMKL air-time slots per show external ID.
 * Populated by SyncWorker enrichment; used by getEpisodes() to avoid
 * hitting SIMKL on every tick. */
export const simklAirSlotCache = new Map<
  string,
  {time: string; timezone: string}
>()

/** Shared cooldown map from simklTvEnrichment — tracks shows SIMKL doesn't have. */
import {noMatchCooldown} from '../../utils/simklTvEnrichment.ts'
import {trackSimklRequest} from '../simkl/SIMKLProvider.ts'

/** Raw TVMaze search result shape from the API. */
interface TVMazeSearchResult {
  score: number
  show: {
    id: number
    name: string
    url: string
    type: string
    language: string | null
    genres: string[]
    status: string | null
    runtime: number | null
    premiered: string | null
    network: {name: string; country?: {timezone?: string} | null} | null
    webChannel: {name: string; country?: {timezone?: string} | null} | null
    image: {medium: string; original: string} | null
    summary: string | null
  }
}

/** Raw TVMaze alternate list (e.g. a BBC One broadcast list). */
interface TVMazeAlternateList {
  id: number
  network: {name: string; country?: {timezone?: string} | null} | null
  webChannel: {name: string; country?: {timezone?: string} | null} | null
}

/** Raw TVMaze alternate episode: a broadcast-local airdate and airtime. */
interface TVMazeAlternateEpisode {
  season: number
  number: number
  airdate: string
  airtime: string | null
}

/** True for an alternate list that is a UK broadcast network (e.g. BBC One). */
function isUkBroadcastList(list: TVMazeAlternateList): boolean {
  return list.network?.country?.timezone === 'Europe/London'
}

/** Raw TVMaze episode shape from the API. */
interface TVMazeEpisode {
  id: number
  name: string
  season: number
  number: number
  airdate: string
  airtime: string | null
  airstamp: string | null
  runtime: number | null
  image: {medium: string; original: string} | null
  summary: string | null
}

/** Raw TVMaze show shape from the single-show endpoint. */
interface TVMazeShow {
  id: number
  name: string
  url: string
  type: string
  language: string | null
  genres: string[]
  status: string | null
  runtime: number | null
  premiered: string | null
  network: {name: string; country?: {timezone?: string} | null} | null
  webChannel: {name: string; country?: {timezone?: string} | null} | null
  image: {medium: string; original: string} | null
  summary: string | null
}

/** Raw TVMaze season shape from /shows/{id}/seasons */
interface TVMazeSeason {
  id: number
  number: number
  name?: string
  episodeOrder: number
  premiereDate: string
  endDate: string
  network: {name: string} | null
  image: {medium: string; original: string} | null
  summary: string | null
}

export const SEASON_INFO_PREFIX = '__season__'

export class TVMazeProvider implements IEpisodeProvider {
  readonly name = 'TVMaze'
  private baseUrl = TVMAZE_BASE_URL

  /** Accept all languages — but exclude anime/donghua type Animation
   *  from non-Western languages since AnimeSchedule handles them. */
  private shouldIncludeShow(
    type: string | null,
    language: string | null,
  ): boolean {
    const isAnimation = type?.toLowerCase().includes('animation') ?? false
    const lang = language?.toLowerCase()
    // Non-Western animation (Chinese donghua, Japanese anime, Korean aeni)
    // is handled by AnimeSchedule — exclude from TVMaze to avoid duplicates.
    if (
      isAnimation &&
      lang &&
      ['chinese', 'japanese', 'korean'].includes(lang)
    ) {
      return false
    }
    return true
  }

  /**
   * Convert a local "YYYY-MM-DD" + "HH:mm" in a given IANA timezone
   * to a UTC ISO string. Uses Intl.DateTimeFormat (built-in, handles
   * DST automatically) — no extra dependency needed.
   */
  private zonedTimeToUtcIso(
    dateStr: string,
    timeStr: string,
    timeZone: string,
  ): string {
    const dateParts = dateStr.split('-').map(Number)
    const timeParts = timeStr.split(':').map(Number)
    const year = dateParts[0] ?? 0
    const month = (dateParts[1] ?? 1) - 1
    const day = dateParts[2] ?? 1
    const hour = timeParts[0] ?? 0
    const minute = timeParts[1] ?? 0

    // Start with a naive UTC guess, then correct for the target zone's
    // actual offset at that instant.
    const guess = new Date(Date.UTC(year, month, day, hour, minute))

    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    const parts = dtf.formatToParts(guess)
    const getPart = (type: string, fallback: number): number => {
      const found = parts.find(p => p.type === type)
      return found ? Number(found.value) : fallback
    }
    const yearNum = getPart('year', year)
    const monthNum = getPart('month', month + 1) - 1
    const dayNum = getPart('day', day)
    const hourNum = getPart('hour', hour)
    const minuteNum = getPart('minute', minute)
    const secondNum = getPart('second', 0)

    const asIfUtc = Date.UTC(
      yearNum,
      monthNum,
      dayNum,
      hourNum === 24 ? 0 : hourNum,
      minuteNum,
      secondNum,
    )
    const offsetMs = guess.getTime() - asIfUtc
    return new Date(guess.getTime() + offsetMs).toISOString()
  }

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    const url = `${this.baseUrl}/search/shows?q=${encodeURIComponent(query)}`
    const response = await fetch(url, {signal: AbortSignal.timeout(10_000)})

    if (!response.ok) {
      console.error(`TVMaze search failed: ${response.status}`)
      return []
    }

    const rawResults = (await response.json()) as TVMazeSearchResult[]

    return rawResults
      .filter(r => this.shouldIncludeShow(r.show.type, r.show.language))
      .map(r => ({
        show: this.mapTVMazeShowToShow(r.show),
        confidence: r.score,
      }))
  }

  async getShow(externalId: string): Promise<Show | null> {
    const url = `${this.baseUrl}/shows/${externalId}`
    const response = await fetch(url)

    if (!response.ok) return null

    const rawShow = (await response.json()) as TVMazeShow
    const show = this.mapTVMazeShowToShow(rawShow)

    // Crew (writers/directors) — best-effort. A failed crew fetch must never
    // fail the whole show lookup; it simply leaves writers/directors unset.
    const crew = await this.fetchCrew(externalId)
    if (crew) {
      const writers = crew
        .filter(c => c.type === 'Writer')
        .map(c => c.person?.name)
        .filter((name): name is string => Boolean(name))
      const directors = crew
        .filter(c => c.type === 'Director')
        .map(c => c.person?.name)
        .filter((name): name is string => Boolean(name))
      if (writers.length) show.writers = writers
      if (directors.length) show.directors = directors
    }

    return show
  }

  /** Fetch the show's crew list from TVMaze (`/shows/{id}/crew`). Returns the
   *  raw entries; each has `type` (e.g. "Writer", "Director") and `person.name`. */
  private async fetchCrew(
    showExternalId: string,
  ): Promise<{type: string; person?: {name?: string}}[] | null> {
    try {
      const response = await fetch(
        `${this.baseUrl}/shows/${showExternalId}/crew`,
        {signal: AbortSignal.timeout(10_000)},
      )
      if (!response.ok) return null
      return (await response.json()) as {
        type: string
        person?: {name?: string}
      }[]
    } catch (err) {
      console.error(
        `[TVMaze] Crew fetch failed for show ${showExternalId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      )
      return null
    }
  }

  /**
   * Fetch season info for a show. Each season object contains:
   * number, episodeOrder, premiereDate, endDate, name.
   */
  async getSeasons(showExternalId: string): Promise<TVMazeSeason[]> {
    const url = `${this.baseUrl}/shows/${showExternalId}/seasons`
    const response = await fetch(url, {signal: AbortSignal.timeout(10_000)})
    if (!response.ok) {
      console.error(`TVMaze seasons fetch failed: ${response.status}`)
      return []
    }
    return (await response.json()) as TVMazeSeason[]
  }

  /**
   * Extract the IANA timezone from a TVMaze show object.
   * Prefers network over webChannel (network is the primary broadcaster).
   */
  private getShowTimezone(show: TVMazeShow | null): string | null {
    if (!show) return null
    return (
      show.network?.country?.timezone ??
      show.webChannel?.country?.timezone ??
      null
    )
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    const [episodesResp, showResp] = await Promise.all([
      fetch(`${this.baseUrl}/shows/${showExternalId}/episodes`),
      fetch(`${this.baseUrl}/shows/${showExternalId}`),
    ])

    if (!episodesResp.ok) {
      console.error(`TVMaze episodes fetch failed: ${episodesResp.status}`)
      return []
    }

    const rawEpisodes = (await episodesResp.json()) as TVMazeEpisode[]
    let rawShow: TVMazeShow | null = null
    if (showResp.ok) {
      rawShow = (await showResp.json()) as TVMazeShow
    } else {
      console.warn(
        `[TVMaze] /shows/${showExternalId} returned ${showResp.status} — ` +
          `timezone unavailable, isAired will fall back to naive UTC comparison. ` +
          `Episodes for this show may show incorrect aired/scheduled status until the next successful sync.`,
      )
    }
    const timeZone = this.getShowTimezone(rawShow)

    // When TVMaze lists a broadcast network, episode `airstamp` can reflect a
    // streaming-only webChannel (e.g. iPlayer) and be identical for the whole
    // series. Prefer the broadcaster's local airtime in that case.
    const hasBroadcastNetwork = Boolean(rawShow?.network)
    const episodes = rawEpisodes.map(e =>
      this.mapTVMazeEpisodeToEpisode(
        showExternalId,
        e,
        timeZone,
        hasBroadcastNetwork,
      ),
    )

    // SIMKL air-time override: TVMaze uses noon UTC as a placeholder for
    // streaming shows. Use the in-memory cache (populated by SyncWorker
    // enrichment) instead of hitting SIMKL every tick.
    try {
      const cached = simklAirSlotCache.get(showExternalId)
      let time24 = cached?.time
      let simklTz = cached?.timezone
      if (time24 && simklTz) {
        console.log(
          `[TVMaze] Using cached SIMKL slot: ${rawShow?.name ?? showExternalId} → ${time24} ${simklTz}`,
        )
      } else if (rawShow) {
        // Check if SIMKL had no match for this show — skip if still in cooldown.
        const cooldownUntil = noMatchCooldown.get(showExternalId)
        if (cooldownUntil && Date.now() < cooldownUntil) {
          console.log(
            `[TVMaze] SIMKL no-match cooldown active for ${rawShow.name} — using TVMaze times`,
          )
        } else {
          // Fallback: fetch from SIMKL if no cached slot (first enrichment)
          const simkl = (
            await import('../ProviderRegistry.ts')
          ).providerRegistry.getProvider('SIMKL') as unknown as {
            clientId: string
          } | null
          if (simkl && trackSimklRequest()) {
            const showTitle = rawShow.name
            const showYear = rawShow.premiered
              ? parseInt(rawShow.premiered, 10)
              : undefined
            const searchUrl = `https://api.simkl.com/search/tv?client_id=${encodeURIComponent(simkl.clientId)}&q=${encodeURIComponent(showTitle)}`
            const searchRsp = await fetch(searchUrl, {
              signal: AbortSignal.timeout(8_000),
            })
            if (searchRsp.ok) {
              const results = (await searchRsp.json()) as Array<{
                title: string
                year: number
                ids: {simkl_id: number}
              }>
              const match =
                results.find(
                  r =>
                    r.title?.toLowerCase() === showTitle.toLowerCase() &&
                    (showYear ? r.year === showYear : true),
                ) ??
                results.find(
                  r => r.title?.toLowerCase() === showTitle.toLowerCase(),
                ) ??
                results[0]
              if (match?.ids?.simkl_id && trackSimklRequest()) {
                const detailRsp = await fetch(
                  `https://api.simkl.com/tv/${match.ids.simkl_id}?client_id=${encodeURIComponent(simkl.clientId)}`,
                  {signal: AbortSignal.timeout(8_000)},
                )
                if (detailRsp.ok) {
                  const detail = (await detailRsp.json()) as {
                    airs?: {time?: string; timezone?: string}
                  }
                  if (detail.airs?.time && detail.airs?.timezone) {
                    const _DAYS: Record<string, number> = {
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
                    if (m?.[1] && m[2] && m[3]) {
                      let h = parseInt(m[1], 10)
                      if (m[3].toUpperCase() === 'AM' && h === 12) h = 0
                      else if (m[3].toUpperCase() === 'PM' && h !== 12) h += 12
                      time24 = `${String(h).padStart(2, '0')}:${m[2]}`
                      simklTz = detail.airs.timezone
                      simklAirSlotCache.set(showExternalId, {
                        time: time24,
                        timezone: simklTz,
                      })
                    }
                  }
                }
              }
            }
          }
        } // end SIMKL no-match cooldown else
      }
      // Apply the air time to episodes
      if (time24 && simklTz) {
        const showTitleLog = rawShow?.name ?? showExternalId
        console.log(
          `[TVMaze] SIMKL override: ${showTitleLog} → ${time24} ${simklTz}`,
        )
        for (const ep of episodes) {
          if (ep.airDate) {
            const utcIso = this.zonedTimeToUtcIso(ep.airDate, time24, simklTz)
            if (utcIso) {
              ep.airTime = time24
              ep.airDateTimeUtc = utcIso
              ep.isAired = new Date(utcIso) <= new Date()
            }
          }
        }
      }
    } catch {
      /* non-fatal — keep TVMaze times */
    }

    // Streaming-only shows (no broadcast network) share one iPlayer airstamp per
    // series. Use the BBC One alternate episode list for matching episodes, and
    // hide the date of any episode it does not cover rather than show the
    // shared, wrong airstamp.
    if (!rawShow?.network && rawShow?.webChannel) {
      const matched = new Set<Episode>()
      try {
        await this.applyAlternateBroadcastTimes(
          showExternalId,
          episodes,
          matched,
        )
      } catch {
        /* non-fatal — unmatched episodes are hidden below */
      }
      for (const ep of episodes) {
        if (!matched.has(ep)) this.clearUnconfirmedAirDate(ep)
      }
    }

    return episodes
  }

  /** Remove a date that TVMaze gives only as a shared streaming airstamp. */
  private clearUnconfirmedAirDate(ep: Episode): void {
    ep.airDate = ''
    ep.airTime = undefined
    ep.airDateTimeUtc = undefined
    ep.isAired = false
  }

  /**
   * Apply BBC One (or other UK broadcaster) local airtimes from a TVMaze
   * alternate episode list to streaming-only episodes. Only episodes whose
   * season and number match an alternate episode are changed; the rest keep
   * the shared TVMaze airstamp.
   */
  private async applyAlternateBroadcastTimes(
    showExternalId: string,
    episodes: Episode[],
    matched: Set<Episode>,
  ): Promise<void> {
    const listsResp = await fetch(
      `${this.baseUrl}/shows/${showExternalId}/alternatelists`,
    )
    if (!listsResp.ok) return
    const lists = (await listsResp.json()) as TVMazeAlternateList[]
    const list = lists.find(isUkBroadcastList)
    if (!list) return

    const altResp = await fetch(
      `${this.baseUrl}/alternatelists/${list.id}/alternateepisodes`,
    )
    if (!altResp.ok) return
    const altEpisodes = (await altResp.json()) as TVMazeAlternateEpisode[]

    const timeZone = list.network?.country?.timezone ?? 'Europe/London'
    for (const ep of episodes) {
      const match = altEpisodes.find(
        a => a.season === ep.seasonNumber && a.number === ep.episodeNumber,
      )
      if (!match?.airdate || !match.airtime) continue
      const utcIso = this.zonedTimeToUtcIso(
        match.airdate,
        match.airtime,
        timeZone,
      )
      if (!utcIso) continue
      ep.airTime = match.airtime
      ep.airDate = match.airdate
      ep.airDateTimeUtc = utcIso
      ep.isAired = new Date(utcIso) <= new Date()
      matched.add(ep)
    }
  }

  async getSchedule(date: string): Promise<Episode[]> {
    const url = `${this.baseUrl}/schedule?date=${date}`
    const response = await fetch(url)

    if (!response.ok) {
      console.error(`TVMaze schedule fetch failed: ${response.status}`)
      return []
    }

    // The schedule endpoint returns episodes across all shows — each
    // item embeds show data with network info. Use it to get timezones.
    interface ScheduleItem {
      id: number
      name: string
      season: number
      number: number
      airdate: string
      airtime: string | null
      airstamp?: string | null
      runtime: number | null
      image: {medium: string; original: string} | null
      summary: string | null
      show?: {
        id: number
        network?: {name: string; country?: {timezone?: string} | null} | null
        webChannel?: {name: string; country?: {timezone?: string} | null} | null
      }
    }

    const rawEpisodes = (await response.json()) as ScheduleItem[]

    return rawEpisodes.map(raw => {
      const showId = raw.show?.id ? String(raw.show.id) : ''
      const timeZone =
        raw.show?.network?.country?.timezone ??
        raw.show?.webChannel?.country?.timezone ??
        null
      return this.mapTVMazeEpisodeToEpisode(
        showId,
        {
          id: raw.id,
          name: raw.name,
          season: raw.season,
          number: raw.number,
          airdate: raw.airdate,
          airtime: raw.airtime,
          airstamp: raw.airstamp ?? null,
          runtime: raw.runtime,
          image: raw.image,
          summary: raw.summary,
        },
        timeZone,
      )
    })
  }

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/shows/1`, {
        signal: AbortSignal.timeout(5_000),
      })
      return response.ok
    } catch {
      return false
    }
  }

  /** Ensure image URLs use HTTPS — Devvit webview blocks HTTP images as mixed content. */
  private toHttps(url: string | null | undefined): string | undefined {
    if (!url) return undefined
    return url.startsWith('http://') ? url.replace('http://', 'https://') : url
  }

  private mapTVMazeShowToShow(raw: TVMazeShow): Show {
    const year = raw.premiered ? Number(raw.premiered.split('-')[0]) : 0
    return {
      id: `tvmaze-${raw.id}`,
      externalId: String(raw.id),
      title: raw.name,
      year: Number.isNaN(year) ? 0 : year,
      imageUrl:
        this.toHttps(raw.image?.medium) ?? this.toHttps(raw.image?.original),
      originalImageUrl: this.toHttps(raw.image?.original),
      summary: raw.summary ? this.stripHtml(raw.summary) : undefined,
      network: raw.network?.name ?? raw.webChannel?.name,
      // Broadcast timezone from the network's home country (e.g. AMC → America/New_York).
      timezone:
        raw.network?.country?.timezone ??
        raw.webChannel?.country?.timezone ??
        undefined,
      status: raw.status ?? undefined,
      genres: raw.genres?.length ? raw.genres : undefined,
      language: raw.language ?? undefined,
      type: this.inferType(raw.type),
      source: 'TVMaze',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  private mapTVMazeEpisodeToEpisode(
    showId: string,
    raw: TVMazeEpisode,
    timeZone: string | null,
    preferLocalAirtime = false,
  ): Episode {
    // TVMaze provides `airstamp` — a pre-computed UTC ISO 8601 timestamp.
    // Use it as the primary source: it's always correct, needs zero conversion,
    // and works even when `airtime` is empty (common for webChannel-only shows).
    // Fall back to airdate+airtime+timezone conversion only when airstamp is missing.
    // For shows with a broadcast network, the local airtime in that network's
    // timezone is used instead, so streaming-only airstamps do not override it.
    let airDateTimeUtc: string | undefined

    if (preferLocalAirtime && raw.airdate && raw.airtime && timeZone) {
      airDateTimeUtc = this.zonedTimeToUtcIso(
        raw.airdate,
        raw.airtime,
        timeZone,
      )
    } else if (raw.airstamp) {
      airDateTimeUtc = raw.airstamp
    } else if (raw.airdate && raw.airtime && timeZone) {
      airDateTimeUtc = this.zonedTimeToUtcIso(
        raw.airdate,
        raw.airtime,
        timeZone,
      )
    }

    let isAired = false
    if (airDateTimeUtc) {
      isAired = new Date(airDateTimeUtc) <= new Date()
    } else if (raw.airdate && raw.airtime) {
      console.warn(
        `[TVMaze] No timezone or airstamp for show ${showId} — ` +
          `treating ${raw.airdate} ${raw.airtime} as UTC. ` +
          `isAired may be incorrect for this episode. ` +
          `Consider adding timezone data for its network.`,
      )
      isAired = new Date(`${raw.airdate}T${raw.airtime}`) <= new Date()
    } else if (raw.airdate) {
      isAired = new Date(raw.airdate) <= new Date()
    }

    // If airtime is empty but airstamp exists, extract the time for display.
    const displayAirTime =
      raw.airtime || (raw.airstamp ? raw.airstamp.slice(11, 16) : undefined)

    return {
      id: `tvmaze-ep-${raw.id}`,
      showId,
      externalId: String(raw.id),
      seasonNumber: raw.season,
      episodeNumber: raw.number,
      title: raw.name,
      airDate: raw.airdate,
      airTime: displayAirTime,
      airDateTimeUtc,
      runtime: raw.runtime ?? undefined,
      imageUrl:
        this.toHttps(raw.image?.medium) ?? this.toHttps(raw.image?.original),
      originalImageUrl: this.toHttps(raw.image?.original),
      summary: raw.summary ? this.stripHtml(raw.summary) : undefined,
      isAired,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  private stripHtml(html: string): string {
    return decodeHtmlEntities(html.replace(/<[^>]*>/g, '').trim())
  }

  private inferType(tvmazeType: string): string | undefined {
    const typeLower = tvmazeType.toLowerCase()
    if (typeLower.includes('anime')) return 'anime'
    if (typeLower.includes('variety') || typeLower.includes('talk'))
      return 'variety'
    if (typeLower.includes('reality')) return 'reality'
    if (typeLower.includes('scripted') || typeLower.includes('documentary'))
      return typeLower
    return tvmazeType || undefined
  }
}
