/**
 * TVMaze provider implementation.
 * Fetches show and episode data from the TVMaze API.
 * The rest of the app never knows TVMaze exists — it receives Show[].
 *
 * API docs: https://www.tvmaze.com/api
 */
import type {IEpisodeProvider, ProviderSearchResult} from '../types.ts'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import {TVMAZE_BASE_URL} from '../../../shared/constants/index.ts'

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
    network: {name: string} | null
    image: {medium: string; original: string} | null
    summary: string | null
  }
}

/** Raw TVMaze episode shape from the API. */
interface TVMazeEpisode {
  id: number
  name: string
  season: number
  number: number
  airdate: string
  airtime: string | null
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
  network: {name: string} | null
  image: {medium: string; original: string} | null
  summary: string | null
}

export class TVMazeProvider implements IEpisodeProvider {
  readonly name = 'TVMaze'
  private baseUrl = TVMAZE_BASE_URL

  async searchShows(query: string): Promise<ProviderSearchResult[]> {
    const url = `${this.baseUrl}/search/shows?q=${encodeURIComponent(query)}`
    const response = await fetch(url)

    if (!response.ok) {
      console.error(`TVMaze search failed: ${response.status}`)
      return []
    }

    const rawResults = (await response.json()) as TVMazeSearchResult[]
    return rawResults.map((r) => ({
      show: this.mapTVMazeShowToShow(r.show),
      confidence: r.score,
    }))
  }

  async getShow(externalId: string): Promise<Show | null> {
    const url = `${this.baseUrl}/shows/${externalId}`
    const response = await fetch(url)

    if (!response.ok) {
      return null
    }

    const rawShow = (await response.json()) as TVMazeShow
    return this.mapTVMazeShowToShow(rawShow)
  }

  async getEpisodes(showExternalId: string): Promise<Episode[]> {
    const url = `${this.baseUrl}/shows/${showExternalId}/episodes`
    const response = await fetch(url)

    if (!response.ok) {
      console.error(`TVMaze episodes fetch failed: ${response.status}`)
      return []
    }

    const rawEpisodes = (await response.json()) as TVMazeEpisode[]
    return rawEpisodes.map((e) => this.mapTVMazeEpisodeToEpisode(showExternalId, e))
  }

  async getSchedule(date: string): Promise<Episode[]> {
    const url = `${this.baseUrl}/schedule?date=${date}`
    const response = await fetch(url)

    if (!response.ok) {
      console.error(`TVMaze schedule fetch failed: ${response.status}`)
      return []
    }

    const rawEpisodes = (await response.json()) as TVMazeEpisode[]
    return rawEpisodes.map((e) => this.mapTVMazeEpisodeToEpisode('', e))
  }

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/shows/1`, {signal: AbortSignal.timeout(5_000)})
      return response.ok
    } catch {
      return false
    }
  }

  /** Map a TVMaze show object to our internal Show model. */
  private mapTVMazeShowToShow(raw: TVMazeShow): Show {
    const year = raw.premiered ? Number(raw.premiered.split('-')[0]) : 0
    return {
      id: `tvmaze-${raw.id}`,
      title: raw.name,
      year: Number.isNaN(year) ? 0 : year,
      imageUrl: raw.image?.medium ?? raw.image?.original,
      summary: raw.summary ? this.stripHtml(raw.summary) : undefined,
      network: raw.network?.name,
      status: raw.status ?? undefined,
      genres: raw.genres?.length ? raw.genres : undefined,
      language: raw.language ?? undefined,
      type: this.inferType(raw.type),
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  /** Map a TVMaze episode object to our internal Episode model. */
  private mapTVMazeEpisodeToEpisode(showId: string, raw: TVMazeEpisode): Episode {
    return {
      id: `tvmaze-ep-${raw.id}`,
      showId,
      externalId: String(raw.id),
      seasonNumber: raw.season,
      episodeNumber: raw.number,
      title: raw.name,
      airDate: raw.airdate,
      airTime: raw.airtime ?? undefined,
      runtime: raw.runtime ?? undefined,
      imageUrl: raw.image?.medium ?? raw.image?.original,
      summary: raw.summary ? this.stripHtml(raw.summary) : undefined,
      isAired: raw.airdate ? new Date(raw.airdate) <= new Date() : false,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  /** Strip HTML tags from TVMaze summary text. */
  private stripHtml(html: string): string {
    return html.replace(/<[^>]*>/g, '').trim()
  }

  /** Map TVMaze type to a normalized content type. */
  private inferType(tvmazeType: string): string | undefined {
    const typeLower = tvmazeType.toLowerCase()
    if (typeLower.includes('anime')) return 'anime'
    if (typeLower.includes('variety') || typeLower.includes('talk')) return 'variety'
    if (typeLower.includes('reality')) return 'reality'
    if (typeLower.includes('scripted') || typeLower.includes('documentary')) return typeLower
    return tvmazeType || undefined
  }
}