/**
 * AniList provider implementation.
 * Secondary source for anime/donghua metadata.
 *
 * API docs: https://docs.anilist.co
 * Endpoint: https://graphql.anilist.co (GraphQL)
 * Auth: Optional Bearer token (public API works without one; a token raises
 *       the rate limit from ~90 to ~300 req/min).
 *
 * Specialization:
 *   - Excellent for search + show metadata: synopsis, genres, studios,
 *     producers, airing status, and — crucially — EXTERNAL & STREAMING LINKS
 *     (official site, Weibo, Tencent Video, WeTV, Bilibili, etc.).
 *   - Episode-level data is limited: AniList only exposes the NEXT airing
 *     episode (airingAt epoch + episode number), not a per-episode back
 *     catalog. getEpisodes() therefore returns just that next episode; the
 *     periodic sync/discovery picks up each new episode as it approaches.
 */

import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import {decodeHtmlEntities} from '../../../shared/utils/decodeHtmlEntities.ts'
import {countryToTimezone} from '../../utils/countryToTimezone.ts'
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'

const ANILIST_URL = 'https://graphql.anilist.co'

// ── AniList GraphQL response shapes ──────────────────────────

interface AniListMedia {
  id: number
  title?: {romaji?: string; english?: string; native?: string} | null
  format?: string | null
  status?: string | null
  episodes?: number | null
  seasonYear?: number | null
  startDate?: {year?: number; month?: number; day?: number} | null
  countryOfOrigin?: string | null
  coverImage?: {large?: string | null} | null
  bannerImage?: string | null
  description?: string | null // HTML
  averageScore?: number | null
  genres?: string[] | null
  studios?: {nodes?: {name: string; isAnimationStudio: boolean}[] | null} | null
  externalLinks?: {site?: string; url?: string; type?: string | null}[] | null
  streamingEpisodes?: {title?: string; url?: string; site?: string}[] | null
  trailer?: {id?: string; site?: string} | null
  nextAiringEpisode?: {airingAt: number; episode: number} | null
}

interface AniListPage {
  Page?: {media?: AniListMedia[]} | null
}

/** Shared GraphQL fragment fields for Media search/detail. */
const MEDIA_FIELDS = `
  id
  title { romaji english native }
  format
  status
  episodes
  seasonYear
  startDate { year month day }
  countryOfOrigin
  coverImage { large }
  description
  genres
  studios { nodes { name isAnimationStudio } }
  externalLinks { site url type }
  streamingEpisodes { title url site }
  trailer { id site }
`

const SEARCH_QUERY = `
  query ($q: String) {
    Page(page: 1, perPage: 8) {
      media(search: $q, type: ANIME, sort: SEARCH_MATCH) {
        ${MEDIA_FIELDS}
      }
    }
  }
`

const SHOW_QUERY = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      ${MEDIA_FIELDS}
    }
  }
`

const EPISODES_QUERY = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      id
      nextAiringEpisode { airingAt episode }
    }
  }
`

const PING_QUERY =
  'query { Page(page: 1, perPage: 1) { media(type: ANIME) { id } } }'

/** Strip HTML tags from AniList's HTML description and decode entities. */
function stripHtml(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, '').trim())
}

export class AniListProvider implements IEpisodeProvider {
  readonly name = 'AniList'
  private readonly apiToken: string | null

  constructor(apiToken?: string) {
    this.apiToken = apiToken?.trim() ? apiToken.trim() : null
  }

  /**
   * POST a GraphQL query with retry + exponential backoff.
   * Network/timeout errors (including gRPC transport failures like
   * "2 UNKNOWN: failed to get 200 response after N attempts") are
   * retried up to MAX_RETRIES times with increasing delays.
   * HTTP 4xx errors are NOT retried (client errors won't self-resolve).
   * HTTP 5xx / rate-limit errors ARE retried.
   */
  private static readonly MAX_RETRIES = 3
  private static readonly BASE_DELAY_MS = 1_000
  private static readonly TIMEOUT_MS = 15_000

  private async gql<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T | null> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
    if (this.apiToken) headers.Authorization = `Bearer ${this.apiToken}`

    const maxRetries = AniListProvider.MAX_RETRIES
    const baseDelay = AniListProvider.BASE_DELAY_MS

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const r = await fetch(ANILIST_URL, {
          method: 'POST',
          headers,
          body: JSON.stringify({query, variables}),
          signal: AbortSignal.timeout(AniListProvider.TIMEOUT_MS),
        })

        if (!r.ok) {
          // Retry on 5xx and 429 (rate-limit); don't retry 4xx client errors.
          const retryable = r.status >= 500 || r.status === 429
          if (retryable && attempt < maxRetries) {
            const delay = baseDelay * 2 ** attempt
            console.warn(
              `[AniList] HTTP ${r.status} (attempt ${attempt + 1}/${maxRetries + 1}) — retrying in ${delay}ms`,
            )
            await new Promise(resolve => setTimeout(resolve, delay))
            continue
          }
          console.error(`[AniList] GraphQL request failed: HTTP ${r.status}`)
          return null
        }

        const json = (await r.json()) as {data?: T}
        return json.data ?? null
      } catch (err) {
        // Network / timeout / gRPC transport errors — retry with backoff.
        if (attempt < maxRetries) {
          const delay = baseDelay * 2 ** attempt
          const msg = err instanceof Error ? err.message : String(err)
          console.warn(
            `[AniList] Network error (attempt ${attempt + 1}/${maxRetries + 1}): ${msg} — retrying in ${delay}ms`,
          )
          await new Promise(resolve => setTimeout(resolve, delay))
          continue
        }
        console.error(
          `[AniList] Request error after ${maxRetries + 1} attempts: ${err instanceof Error ? err.message : String(err)}`,
        )
        return null
      }
    }

    return null
  }

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    const data = await this.gql<AniListPage>(SEARCH_QUERY, {q: query})
    const media = data?.Page?.media ?? []
    return media.map((m, index) => ({
      show: this.mapMediaToShow(m),
      // No relevance score returned by AniList — approximate by rank.
      confidence: Math.max(0.3, 1 - index * 0.08),
    }))
  }

  async getShow(externalId: string): Promise<Show | null> {
    const id = Number(externalId)
    if (!Number.isInteger(id) || id <= 0) return null
    const data = await this.gql<{Media?: AniListMedia | null}>(SHOW_QUERY, {id})
    const media = data?.Media
    if (!media) return null
    return this.mapMediaToShow(media)
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    const id = Number(showExternalId)
    if (!Number.isInteger(id) || id <= 0) return []
    const data = await this.gql<{Media?: AniListMedia | null}>(EPISODES_QUERY, {
      id,
    })
    const next = data?.Media?.nextAiringEpisode
    if (!next?.airingAt) return []

    const airingMs = next.airingAt * 1000
    const dt = new Date(airingMs)
    if (Number.isNaN(dt.getTime())) return []

    const episodeNumber = next.episode
    const extId = `${showExternalId}-${episodeNumber}`
    return [
      {
        id: `anilist-ep-${extId}`,
        showId: `anilist-${showExternalId}`,
        externalId: extId,
        seasonNumber: 1,
        episodeNumber,
        title: `Episode ${episodeNumber}`,
        airDate: dt.toISOString().slice(0, 10),
        airTime: dt.toISOString().slice(11, 16),
        airDateTimeUtc: dt.toISOString(),
        isAired: airingMs <= Date.now(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]
  }

  async getSchedule(_date: string): Promise<Episode[]> {
    return [] // AniList has no date-range schedule endpoint used here
  }

  async isAvailable(): Promise<boolean> {
    try {
      const r = await fetch(ANILIST_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({query: PING_QUERY}),
        signal: AbortSignal.timeout(5_000),
      })
      return r.ok
    } catch {
      return false
    }
  }

  /** Map an AniList Media object to our internal Show model. */
  private mapMediaToShow(m: AniListMedia): Show {
    const title =
      m.title?.english ?? m.title?.romaji ?? m.title?.native ?? 'Unknown'
    const year = m.seasonYear ?? m.startDate?.year ?? 0
    const isDonghua = m.countryOfOrigin?.toUpperCase() === 'CN'

    // AniList splits studio nodes by role: isAnimationStudio = animation
    // studio, otherwise a producer (e.g. Tencent Penguin Pictures, Fanqie).
    const studioNames = (m.studios?.nodes ?? [])
      .filter(s => s.isAnimationStudio)
      .map(s => s.name)
    const producerNames = (m.studios?.nodes ?? [])
      .filter(s => !s.isAnimationStudio)
      .map(s => s.name)

    // Streaming links: dedupe per-episode streamingEpisodes by site so the
    // post shows one link per platform (Tencent, WeTV, Bilibili…).
    const seenSites = new Set<string>()
    const streamingLinks: {label: string; url: string}[] = []
    for (const ep of m.streamingEpisodes ?? []) {
      const site = ep.site?.trim()
      const url = ep.url?.trim()
      if (!site || !url || seenSites.has(site.toLowerCase())) continue
      seenSites.add(site.toLowerCase())
      streamingLinks.push({label: site, url})
    }

    return {
      id: `anilist-${m.id}`,
      externalId: String(m.id),
      title,
      year,
      imageUrl: m.coverImage?.large ?? m.bannerImage ?? undefined,
      summary: m.description ? stripHtml(m.description) : undefined,
      // AniList has no network field — surface the primary streaming platform
      // when available so the post can still show a "Network" line.
      network: streamingLinks[0]?.label ?? undefined,
      status: m.status ?? undefined,
      genres: m.genres?.length ? m.genres : undefined,
      studios: studioNames.length ? studioNames : undefined,
      producers: producerNames.length ? producerNames : undefined,
      timezone: countryToTimezone(m.countryOfOrigin ?? undefined),
      language: m.countryOfOrigin?.toLowerCase() ?? undefined,
      type: isDonghua ? 'donghua' : 'anime',
      externalLinks: (m.externalLinks ?? [])
        .map(l => ({label: l.site?.trim() || 'Link', url: l.url?.trim() ?? ''}))
        .filter(l => l.url.length > 0),
      streamingLinks: streamingLinks.length ? streamingLinks : undefined,
      source: 'AniList',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }
}
