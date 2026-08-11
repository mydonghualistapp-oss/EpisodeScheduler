/**
 * API client for communicating with the Devvit server backend.
 */
import type {
  SearchShowsResult,
  SeasonResult,
  SearchShowsRsp,
  UpcomingEpisodePreview,
  EpisodeWithStatus,
} from '../../shared/api.ts'
import type {ScheduleItem} from '../../shared/api.ts'

export interface SearchResult {
  data: SearchShowsResult[]
  providerStatus?: {total: number; succeeded: number; failed: number}
}

export class ApiClient {
  private baseUrl: string

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl
  }

  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}/${path}`
    const rsp = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    })

    if (!rsp.ok) {
      const body = await rsp.text()
      throw new Error(`API error ${rsp.status}: ${body || rsp.statusText}`)
    }

    return rsp.json() as Promise<T>
  }

  /** Server-side search proxy. */
  async searchShows(query: string): Promise<SearchResult> {
    const rsp = await this.request<SearchShowsRsp>(
      `api/v1/shows/search?q=${encodeURIComponent(query)}`,
    )
    if ('success' in rsp && rsp.success) {
      return {data: rsp.data, providerStatus: rsp.providerStatus}
    }
    return {data: []}
  }

  /** List tracked shows. */
  async listTrackedShows(): Promise<import('../../shared/api.ts').TrackedShowItem[]> {
    try {
      const rsp = await this.request<{success: boolean; data: import('../../shared/api.ts').TrackedShowItem[]}>('api/v1/shows/tracked')
      if (rsp.success) return rsp.data
      return []
    } catch {
      return []
    }
  }

  /** Fetch seasons for a show (TVMaze only). */
  async getSeasons(showId: string): Promise<SeasonResult[]> {
    const rsp = await this.request<{success: boolean; data: SeasonResult[]}>(
      `api/v1/shows/seasons?id=${encodeURIComponent(showId)}`,
    )
    if (rsp.success) return rsp.data
    return []
  }

  /** Track a show with a specific season + per-show post configuration. */
  async trackShow(
    show: SearchShowsResult,
    subreddit: string,
    season: number,
    config?: Partial<{
      titleTemplate: string
      postLeadTimeMinutes: number
      stickyPost: boolean
      contestMode: boolean
      lockAfterDays: number | null
    }>,
  ): Promise<string> {
    const rsp = await this.request<{success: boolean; id: string; episodesFound: number} | {error: string}>(
      'api/v1/shows/track',
      {
        method: 'POST',
        body: JSON.stringify({show, subreddit, season, ...config}),
      },
    )
    if ('success' in rsp && rsp.success) return rsp.id
    throw new Error('Track failed')
  }

  /** Get the subreddit where this app is installed. Returns empty string in dev. */
  async getCurrentSubreddit(): Promise<string> {
    try {
      const rsp = await this.request<{success: boolean; name: string}>('api/v1/subreddit')
      if (rsp.success) return rsp.name
      return ''
    } catch {
      return ''
    }
  }

  /** Look up the first upcoming episode from the provider for the dialog preview. */
  async getUpcomingEpisode(showId: string, season: number): Promise<UpcomingEpisodePreview | null> {
    try {
      const rsp = await this.request<{success: boolean; data: UpcomingEpisodePreview | null}>(
        `api/v1/shows/upcoming-episode?showId=${encodeURIComponent(showId)}&season=${season}`,
      )
      if (rsp.success && rsp.data) return rsp.data
      return null
    } catch {
      return null
    }
  }

  /** Get episodes with post statuses for a tracked show (dashboard grid). */
  async getTrackedEpisodes(trackedId: string): Promise<EpisodeWithStatus[]> {
    try {
      const rsp = await this.request<{success: boolean; data: EpisodeWithStatus[]}>(
        `api/v1/shows/episodes?trackedId=${encodeURIComponent(trackedId)}`,
      )
      if (rsp.success) return rsp.data
      return []
    } catch {
      return []
    }
  }

  /** Untrack a show — removes it from the schedule. */
  async untrackShow(trackedId: string, subreddit: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>('api/v1/shows/untrack', {
        method: 'POST',
        body: JSON.stringify({id: trackedId, subreddit}),
      })
      return rsp.success
    } catch {
      return false
    }
  }

  /** Manually trigger episode sync for a tracked show. */
  async syncShow(trackedId: string): Promise<number> {
    try {
      const rsp = await this.request<{success: boolean; episodesFound: number}>('api/v1/shows/sync', {
        method: 'POST',
        body: JSON.stringify({trackedId}),
      })
      if (rsp.success) return rsp.episodesFound
      return 0
    } catch {
      return 0
    }
  }

  /** Get moderator dashboard summary (upcoming posts, failed posts, sync status). */
  async getDashboardSummary(): Promise<{
    upcomingCount: number
    upcoming: {id: string; title: string; scheduledAt: string; trackedShowId: string; subreddit: string}[]
    publishedCount: number
    failedCount: number
    failedPosts: {id: string; title: string; error: string; retryCount: number; scheduledAt: string; trackedShowId: string}[]
    syncStatus: {lastSyncAt: string | null; lastSyncCount: number; lastSyncError: string | null}
    trackedShowsCount: number
  } | null> {
    try {
      const rsp = await this.request<{success: boolean; data: any}>('api/v1/dashboard')
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }

  /** Delete a posted Reddit thread. */
  async deletePost(postId: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>('api/v1/schedule/delete', {
        method: 'POST',
        body: JSON.stringify({postId}),
      })
      return rsp.success
    } catch {
      return false
    }
  }

  /** Edit the body of a posted Reddit thread. */
  async editPost(postId: string, newBody: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>('api/v1/schedule/edit', {
        method: 'POST',
        body: JSON.stringify({postId, newBody}),
      })
      return rsp.success
    } catch {
      return false
    }
  }

  /** Get the current tracked show configuration for the Edit Settings dialog. */
  async getTrackedShowSettings(trackedId: string): Promise<{
    show: {id: string; title: string; year: number; imageUrl?: string; network?: string; source?: string}
    season: number
    titleTemplate: string
    postLeadTimeMinutes: number
    stickyPost: boolean
    contestMode: boolean
    lockAfterDays: number | null
  } | null> {
    try {
      const rsp = await this.request<{success: boolean; data: any}>(
        `api/v1/shows/settings?trackedId=${encodeURIComponent(trackedId)}`,
      )
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }

  /** Update a tracked show's configuration. */
  async updateTrackedShow(
    trackedId: string,
    config: {titleTemplate: string; postLeadTimeMinutes: number; stickyPost: boolean; contestMode: boolean; lockAfterDays: number | null},
  ): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>('api/v1/shows/settings', {
        method: 'POST',
        body: JSON.stringify({trackedId, ...config}),
      })
      return rsp.success
    } catch {
      return false
    }
  }

  /** Retry a failed post — resets it to "pending" so it re-enters the scheduling pipeline. */
  async retryPost(postId: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>('api/v1/schedule/retry', {
        method: 'POST',
        body: JSON.stringify({postId}),
      })
      return rsp.success
    } catch {
      return false
    }
  }

  /** Trigger a full provider sync for all tracked shows. */
  async syncAll(): Promise<{showsSynced: number}> {
    try {
      const rsp = await this.request<{success: boolean; showsSynced: number}>('api/v1/sync-all', {
        method: 'POST',
      })
      if (rsp.success) return {showsSynced: rsp.showsSynced}
      return {showsSynced: 0}
    } catch {
      return {showsSynced: 0}
    }
  }

  async getSchedule(): Promise<ScheduleItem[]> {
    const rsp = await this.request<{success: boolean; data: ScheduleItem[]}>('api/v1/schedule')
    if (rsp.success) return rsp.data
    return []
  }

  async getSettings(): Promise<Record<string, unknown>> {
    return this.request('api/v1/settings')
  }

  async saveSettings(settings: Record<string, unknown>): Promise<void> {
    await this.request('api/v1/settings', {
      method: 'POST',
      body: JSON.stringify({settings}),
    })
  }
}
