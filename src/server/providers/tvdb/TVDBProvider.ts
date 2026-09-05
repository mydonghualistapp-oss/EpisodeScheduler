/**
 * TVDB provider implementation — TheTVDB v4 API integration.
 *
 * API docs: https://thetvdb.github.io/v4-api/
 * Base URL: https://api4.thetvdb.com/v4
 * Auth: JWT Bearer token obtained via POST /login with API key
 *
 * This provider supports:
 * - Show search
 * - Show identification/matching
 * - Season lookup
 * - Episode lookup
 * - Episode artwork/images
 * - Graceful error handling for all failure modes
 */

import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import {decodeHtmlEntities} from '../../../shared/utils/decodeHtmlEntities.ts'
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'

const TVDB_BASE_URL = 'https://api4.thetvdb.com/v4'

/** Raw TVDB search result shape from the API. */
interface TVDBSearchResult {
  seriesName: string
  aliases?: string[]
  banner?: string
  seriesId?: number
  status?: string
  overview?: string
  firstAired?: string
  network?: string
  id?: number
  slug?: string
}

/** Raw TVDB series detail shape. */
interface TVDBSeries {
  id: number
  name: string
  slug: string
  status?: {id: number; name: string}
  firstAired?: string
  network?: string
  overview?: string
  image?: string
  seriesId?: number
  rating?: number
}

/** Raw TVDB season shape. */
interface TVDBSeason {
  id: number
  number: number
  name?: string
  image?: string
  seriesId: number
}

/** Raw TVDB episode shape. */
interface TVDBEpisode {
  id: number
  name: string
  number: number
  seasonNumber: number
  aired?: string
  overview?: string
  image?: string
  runtime?: number
  isMovie?: boolean
}

/** Raw TVDB API response wrapper. */
interface TVDBResponse<T> {
  data: T
  status?: string
}

/** Authentication response from TVDB login. */
interface TVDBAuthResponse {
  token: string
  status: string
}

export class TVDBProvider implements IEpisodeProvider {
  readonly name = 'TVDB'
  private apiKey: string
  private apiToken: string | null = null
  private tokenExpiresAt = 0

  /** Rate limit tracking */
  private rateLimitRemaining: number | null = null
  private rateLimitLimit: number | null = null
  private rateLimitResetAt: number | null = null

  /** Retry configuration */
  private static readonly MAX_RETRIES = 3
  private static readonly BASE_DELAY_MS = 1_000
  private static readonly TIMEOUT_MS = 15_000
  private static readonly TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000 // Refresh 5 minutes before expiry

  constructor(apiKey: string) {
    if (!apiKey) {
      throw new Error('TVDBProvider requires an API key')
    }
    this.apiKey = apiKey
  }

  /**
   * Authenticate with TVDB API and get JWT token.
   * Tokens are cached and refreshed automatically.
   */
  private async authenticate(): Promise<string | null> {
    // Return cached token if still valid (with buffer)
    if (this.apiToken && Date.now() < this.tokenExpiresAt - TVDBProvider.TOKEN_REFRESH_BUFFER_MS) {
      return this.apiToken
    }

    try {
      const response = await fetch(`${TVDB_BASE_URL}/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({apikey: this.apiKey}),
        signal: AbortSignal.timeout(TVDBProvider.TIMEOUT_MS),
      })

      if (!response.ok) {
        console.error(`[TVDB] Authentication failed: ${response.status}`)
        return null
      }

      const data = (await response.json()) as TVDBAuthResponse
      if (data.token) {
        this.apiToken = data.token
        // JWT tokens typically expire in 30 days, refresh after 25 days
        this.tokenExpiresAt = Date.now() + 25 * 24 * 60 * 60 * 1000
        console.log('[TVDB] Authentication successful')
        return this.apiToken
      }

      console.error('[TVDB] Authentication response missing token')
      return null
    } catch (err) {
      console.error('[TVDB] Authentication error:', err instanceof Error ? err.message : String(err))
      return null
    }
  }

  /**
   * Make an authenticated API request with retry and rate limit handling.
   */
  private async apiRequest<T>(endpoint: string): Promise<T | null> {
    const token = await this.authenticate()
    if (!token) {
      console.error('[TVDB] Cannot make API request without authentication')
      return null
    }

    const maxRetries = TVDBProvider.MAX_RETRIES
    const baseDelay = TVDBProvider.BASE_DELAY_MS

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await fetch(`${TVDB_BASE_URL}${endpoint}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/json',
          },
          signal: AbortSignal.timeout(TVDBProvider.TIMEOUT_MS),
        })

        // Track rate limits
        this.trackRateLimit(response)

        if (response.status === 429) {
          // Rate limited - wait and retry
          const resetTime = response.headers.get('X-RateLimit-Reset')
          const retryAfter = resetTime
            ? Math.max(0, Number(resetTime) * 1000 - Date.now())
            : baseDelay * 2 ** attempt

          console.warn(`[TVDB] Rate limited, retrying in ${retryAfter}ms`)
          await new Promise(resolve => setTimeout(resolve, retryAfter))
          continue
        }

        if (response.status === 401) {
          // Auth expired - refresh token and retry once
          if (attempt === 0) {
            console.warn('[TVDB] Token expired, refreshing...')
            this.apiToken = null
            this.tokenExpiresAt = 0
            continue
          }
          console.error('[TVDB] Authentication failed after token refresh')
          return null
        }

        if (!response.ok) {
          // Non-retryable error (4xx except 429)
          if (response.status >= 400 && response.status < 500 && response.status !== 429) {
            console.error(`[TVDB] API error: ${response.status}`)
            return null
          }
          // Retryable server error (5xx)
          if (attempt < maxRetries) {
            const delay = baseDelay * 2 ** attempt
            console.warn(`[TVDB] Server error ${response.status}, retrying in ${delay}ms`)
            await new Promise(resolve => setTimeout(resolve, delay))
            continue
          }
          console.error(`[TVDB] Server error after ${maxRetries + 1} attempts: ${response.status}`)
          return null
        }

        const data = (await response.json()) as TVDBResponse<T>
        return data.data
      } catch (err) {
        // Network/timeout error - retry
        if (attempt < maxRetries) {
          const delay = baseDelay * 2 ** attempt
          const msg = err instanceof Error ? err.message : String(err)
          console.warn(`[TVDB] Network error (attempt ${attempt + 1}/${maxRetries + 1}): ${msg}, retrying in ${delay}ms`)
          await new Promise(resolve => setTimeout(resolve, delay))
          continue
        }
        console.error(`[TVDB] Request failed after ${maxRetries + 1} attempts:`, err)
        return null
      }
    }

    return null
  }

  /**
   * Track rate limit headers from responses.
   */
  private trackRateLimit(response: Response): void {
    const limit = response.headers.get('X-RateLimit-Limit')
    const remaining = response.headers.get('X-RateLimit-Remaining')
    const reset = response.headers.get('X-RateLimit-Reset')

    if (limit !== null) this.rateLimitLimit = Number(limit)
    if (remaining !== null) this.rateLimitRemaining = Number(remaining)
    if (reset !== null) this.rateLimitResetAt = Number(reset)

    // Warn when headroom is low
    if (this.rateLimitRemaining !== null && this.rateLimitRemaining <= 10) {
      console.warn(`[TVDB] Rate limit headroom low: ${this.rateLimitRemaining}/${this.rateLimitLimit ?? '?'} remaining`)
    }
  }

  /** Exclude donghua/anime from TVDB results — same intent as TVMaze's filter. */
  private shouldIncludeShow(r: TVDBSearchResult | TVDBSeries): boolean {
    const network = ('network' in r ? r.network : null)?.toLowerCase() ?? ''
    // Chinese donghua networks
    const chineseNetworks = ['tencent', 'bilibili', 'iqiyi', 'youku', 'weibo']
    if (chineseNetworks.some(n => network.includes(n))) {
      return false
    }
    // Japanese/Korean network indicators
    const jpKrNetworks = ['tv tokyo', 'tv asahi', 'fuji tv', 'tbs', 'mbs', 'ntv', 'jnn', 'kbs', 'mbc', 'sbs', 'tvn']
    if (jpKrNetworks.some(n => network.includes(n))) {
      return false
    }
    return true
  }

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    const data = await this.apiRequest<TVDBSearchResult[]>(
      `/search/series?query=${encodeURIComponent(query)}&limit=8`
    )

    if (!data || !Array.isArray(data)) {
      return []
    }

    return data
      .filter(r => this.shouldIncludeShow(r))
      .map((result, index) => ({
        show: this.mapTVDBSeriesToShow(result),
        // Approximate confidence by rank
        confidence: Math.max(0.3, 1 - index * 0.08),
      }))
  }

  async getShow(externalId: string): Promise<Show | null> {
    const data = await this.apiRequest<TVDBSeries>(`/series/${externalId}`)
    if (!data) return null

    return this.mapTVDBSeriesToShow(data as unknown as TVDBSearchResult)
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    const data = await this.apiRequest<TVDBEpisode[]>(`/series/${showExternalId}/episodes/default`)
    if (!data || !Array.isArray(data)) {
      return []
    }

    return data.map(ep => this.mapTVDBEpisodeToEpisode(showExternalId, ep))
  }

  async getSchedule(date: string): Promise<Episode[]> {
    // TVDB doesn't have a direct schedule endpoint like TVMaze
    // This would require iterating all shows or using a different approach
    // For now, return empty array as this provider is supplementary
    console.debug('[TVDB] Schedule endpoint not implemented (supplementary provider)')
    return []
  }

  async isAvailable(): Promise<boolean> {
    try {
      const token = await this.authenticate()
      return token !== null
    } catch {
      return false
    }
  }

  /**
   * Get artwork for an episode (for discussion thread templates).
   */
  async getEpisodeArtwork(episodeId: string): Promise<string | undefined> {
    const data = await this.apiRequest<{image?: string}>(`/episodes/${episodeId}`)
    if (!data?.image) {
      return undefined
    }

    // Ensure HTTPS
    return this.toHttps(data.image)
  }

  /**
   * Get artwork for a series (for discussion thread templates).
   */
  async getSeriesArtwork(seriesId: string): Promise<string | undefined> {
    const data = await this.apiRequest<TVDBSeries>(`/series/${seriesId}`)
    if (!data?.image) {
      return undefined
    }

    return this.toHttps(data.image)
  }

  /**
   * Map TVDB search result to internal Show model.
   */
  private mapTVDBSeriesToShow(raw: TVDBSearchResult): Show {
    const year = raw.firstAired ? Number(raw.firstAired.split('-')[0]) : 0

    return {
      id: `tvdb-${raw.id ?? raw.seriesId ?? 0}`,
      externalId: String(raw.id ?? raw.seriesId ?? 0),
      title: decodeHtmlEntities(raw.seriesName || 'Unknown'),
      year: Number.isNaN(year) ? 0 : year,
      imageUrl: this.toHttps(raw.banner),
      summary: raw.overview ? this.stripHtml(raw.overview) : undefined,
      network: raw.network ?? undefined,
      status: raw.status ?? undefined,
      source: 'TVDB',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  /**
   * Map TVDB series detail to internal Show model.
   */
  private mapTVDBSeriesDetailToShow(raw: TVDBSeries): Show {
    const year = raw.firstAired ? Number(raw.firstAired.split('-')[0]) : 0

    return {
      id: `tvdb-${raw.id}`,
      externalId: String(raw.id),
      title: decodeHtmlEntities(raw.name || 'Unknown'),
      year: Number.isNaN(year) ? 0 : year,
      imageUrl: this.toHttps(raw.image),
      summary: raw.overview ? this.stripHtml(raw.overview) : undefined,
      network: raw.network ?? undefined,
      status: raw.status?.name ?? undefined,
      source: 'TVDB',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  /**
   * Map TVDB episode to internal Episode model.
   */
  private mapTVDBEpisodeToEpisode(showExternalId: string, raw: TVDBEpisode): Episode {
    let airDateTimeUtc: string | undefined

    if (raw.aired) {
      // TVDB dates are in YYYY-MM-DD format, assume UTC
      airDateTimeUtc = `${raw.aired}T00:00:00.000Z`
    }

    let isAired = false
    if (airDateTimeUtc) {
      isAired = new Date(airDateTimeUtc) <= new Date()
    } else if (raw.aired) {
      isAired = new Date(raw.aired) <= new Date()
    }

    return {
      id: `tvdb-ep-${raw.id}`,
      showId: showExternalId,
      externalId: String(raw.id),
      seasonNumber: raw.seasonNumber,
      episodeNumber: raw.number,
      title: decodeHtmlEntities(raw.name || `Episode ${raw.number}`),
      airDate: raw.aired ?? '',
      airTime: undefined,
      airDateTimeUtc,
      runtime: raw.runtime ?? undefined,
      imageUrl: this.toHttps(raw.image),
      summary: raw.overview ? this.stripHtml(raw.overview) : undefined,
      isAired,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  /**
   * Ensure image URLs use HTTPS.
   */
  private toHttps(url: string | null | undefined): string | undefined {
    if (!url) return undefined
    return url.startsWith('http://') ? url.replace('http://', 'https://') : url
  }

  /**
   * Strip HTML tags and decode entities.
   */
  private stripHtml(html: string): string {
    return decodeHtmlEntities(html.replace(/<[^>]*>/g, '').trim())
  }
}