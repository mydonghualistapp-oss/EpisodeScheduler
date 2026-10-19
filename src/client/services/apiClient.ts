/**
 * API client for communicating with the Devvit server backend.
 */
import type {
  AppInfoRsp,
  AppSettingsPayload,
  DevCleanupRsp,
  EpisodeWithStatus,
  PublicCountdownItem,
  ScheduleItem,
  SearchShowsResult,
  SearchShowsRsp,
  SeasonResult,
  UpcomingEpisodePreview,
} from '../../shared/api.ts'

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
  async listTrackedShows(): Promise<
    import('../../shared/api.ts').TrackedShowItem[]
  > {
    try {
      const rsp = await this.request<{
        success: boolean
        data: import('../../shared/api.ts').TrackedShowItem[]
      }>('api/v1/shows/tracked')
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
      bodyTemplateOverride: string
      postLeadTimeMinutes: number
      flairTemplateId: string
      flairText: string
      backfillAiredEpisodes: boolean
      spoilerSynopsis: boolean
      extraImageUrl: string
      extraImageData: string
      titleSeason: number | null
      stickyPosition: number | null
      stickyDurationMinutes: number | null
    }>,
  ): Promise<string> {
    const rsp = await this.request<
      {success: boolean; id: string; episodesFound: number} | {error: string}
    >('api/v1/shows/track', {
      method: 'POST',
      body: JSON.stringify({show, subreddit, season, ...config}),
    })
    if ('success' in rsp && rsp.success) return rsp.id
    throw new Error('Track failed')
  }

  /** Get the subreddit where this app is installed. Returns empty string in dev. */
  async getCurrentSubreddit(): Promise<string> {
    try {
      const rsp = await this.request<{success: boolean; name: string}>(
        'api/v1/subreddit',
      )
      if (rsp.success) return rsp.name
      return ''
    } catch {
      return ''
    }
  }

  /** The app version installed in this community. Empty strings in dev, where
   *  the platform does not report a version. */
  async getAppInfo(): Promise<{version: string; subreddit: string}> {
    try {
      const rsp = await this.request<AppInfoRsp>('api/v1/app-info')
      if (rsp.success) return {version: rsp.version, subreddit: rsp.subreddit}
      return {version: '', subreddit: ''}
    } catch {
      return {version: '', subreddit: ''}
    }
  }

  /** Public next-episode countdowns. Safe for non-mods (no auth required).
   *  Returns [] on any failure so the public shell degrades gracefully. */
  async getPublicCountdowns(): Promise<PublicCountdownItem[]> {
    try {
      const rsp = await this.request<{
        success: boolean
        data: PublicCountdownItem[]
      }>('api/public/countdowns')
      if (rsp.success) return rsp.data
      return []
    } catch {
      return []
    }
  }

  /** Public session info — whether the viewer is a moderator of the installed
   *  subreddit. Safe for non-mods; only reveals the caller's own status. */
  async getSession(): Promise<{isModerator: boolean; subreddit: string}> {
    try {
      const rsp = await this.request<{
        success: boolean
        isModerator: boolean
        subreddit: string
      }>('api/public/session')
      if (rsp.success)
        return {isModerator: rsp.isModerator, subreddit: rsp.subreddit}
      return {isModerator: false, subreddit: ''}
    } catch {
      return {isModerator: false, subreddit: ''}
    }
  }

  /** Look up the first upcoming episode from the provider for the dialog preview. */
  async getUpcomingEpisode(
    showId: string,
    season: number,
  ): Promise<UpcomingEpisodePreview | null> {
    try {
      const rsp = await this.request<{
        success: boolean
        data: UpcomingEpisodePreview | null
      }>(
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
      const rsp = await this.request<{
        success: boolean
        data: EpisodeWithStatus[]
      }>(`api/v1/shows/episodes?trackedId=${encodeURIComponent(trackedId)}`)
      if (rsp.success) return rsp.data
      return []
    } catch {
      return []
    }
  }

  /** Untrack a show — removes it from the schedule. */
  async untrackShow(trackedId: string, subreddit: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/shows/untrack',
        {
          method: 'POST',
          body: JSON.stringify({id: trackedId, subreddit}),
        },
      )
      return rsp.success
    } catch {
      return false
    }
  }

  /** Delete a show entirely — removes tracking AND deletes its Reddit posts
   * (Discussion Hub + every posted episode thread). */
  async deleteShow(
    trackedId: string,
    subreddit: string,
  ): Promise<{success: boolean; deleted: number; failed: number}> {
    try {
      return await this.request<{
        success: boolean
        deleted: number
        failed: number
      }>('api/v1/shows/delete', {
        method: 'POST',
        body: JSON.stringify({id: trackedId, subreddit}),
      })
    } catch {
      return {success: false, deleted: 0, failed: 0}
    }
  }

  /** Manually trigger episode sync for a tracked show. */
  async syncShow(trackedId: string): Promise<number> {
    try {
      const rsp = await this.request<{success: boolean; episodesFound: number}>(
        'api/v1/shows/sync',
        {
          method: 'POST',
          body: JSON.stringify({trackedId}),
        },
      )
      if (rsp.success) return rsp.episodesFound
      return 0
    } catch {
      return 0
    }
  }

  /** Get moderator dashboard summary (upcoming posts, failed posts, sync status). */
  async getDashboardSummary(): Promise<{
    upcomingCount: number
    upcoming: {
      id: string
      title: string
      scheduledAt: string
      trackedShowId: string
      subreddit: string
    }[]
    publishedCount: number
    failedCount: number
    failedPosts: {
      id: string
      title: string
      error: string
      retryCount: number
      scheduledAt: string
      trackedShowId: string
    }[]
    syncStatus: {
      lastSyncAt: string | null
      lastSyncCount: number
      lastSyncError: string | null
    }
    trackedShowsCount: number
  } | null> {
    try {
      const rsp = await this.request<{success: boolean; data: any}>(
        'api/v1/dashboard',
      )
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }

  /** Delete a posted Reddit thread. */
  async deletePost(postId: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/schedule/delete',
        {
          method: 'POST',
          body: JSON.stringify({postId}),
        },
      )
      return rsp.success
    } catch {
      return false
    }
  }

  /** Search Reddit for all bot posts and return with storage status. */
  async managePosts(): Promise<{
    posts: Array<{
      redditPostId: string
      title: string
      subreddit: string
      author: string
      score: number
      numComments: number
      created: number
      removedByModerator: boolean
      removedByReddit: boolean
      storageStatus: 'linked' | 'orphan'
      showTitle: string
      isHub: boolean
    }>
    stats: {total: number; linked: number; orphaned: number}
  } | null> {
    try {
      const rsp = await this.request<{
        success: boolean
        posts: Array<{
          redditPostId: string
          title: string
          subreddit: string
          author: string
          score: number
          numComments: number
          created: number
          removedByModerator: boolean
          removedByReddit: boolean
          storageStatus: 'linked' | 'orphan'
          showTitle: string
          isHub: boolean
        }>
        stats: {total: number; linked: number; orphaned: number}
      }>('api/v1/schedule/manage-posts', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      if (rsp.success) return rsp
      return null
    } catch {
      return null
    }
  }

  /** Delete a Reddit post by its Reddit ID (no storage record needed). */
  async deleteRedditPost(redditPostId: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/schedule/delete-reddit-post',
        {
          method: 'POST',
          body: JSON.stringify({redditPostId}),
        },
      )
      return rsp.success
    } catch {
      return false
    }
  }

  /** Remove duplicate posted records for an episode (keeps the most recent). */
  async cleanDuplicates(
    episodeId: string,
    trackedShowId: string,
  ): Promise<number> {
    try {
      const rsp = await this.request<{success: boolean; deleted: number}>(
        'api/v1/schedule/clean-duplicates',
        {
          method: 'POST',
          body: JSON.stringify({episodeId, trackedShowId}),
        },
      )
      return rsp.deleted ?? 0
    } catch {
      return 0
    }
  }

  /** Fetch the current title/body of a posted Reddit thread (source of truth for the editor). */
  async getPostContent(
    postId: string,
  ): Promise<{title: string; body: string} | null> {
    try {
      const rsp = await this.request<{
        success: boolean
        data: {title: string; body: string}
      }>(`api/v1/schedule/post-content?postId=${encodeURIComponent(postId)}`)
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }

  /**
   * Edit the body of a posted Reddit thread. Returns a structured result so the
   * edit dialog can surface the server's error message on failure.
   */
  async editPost(
    postId: string,
    newBody: string,
    imageUrl?: string,
    imageData?: string,
  ): Promise<{success: boolean; error?: string}> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/schedule/edit',
        {
          method: 'POST',
          body: JSON.stringify({
            postId,
            newBody,
            imageUrl: imageUrl || undefined,
            imageData: imageData || undefined,
          }),
        },
      )
      return {success: rsp.success}
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const match = raw.match(/\{.*\}$/)
      let detail = raw
      if (match) {
        try {
          const parsed = JSON.parse(match[0]) as {error?: string}
          if (parsed.error) detail = parsed.error
        } catch {
          // keep the raw message
        }
      }
      return {success: false, error: detail}
    }
  }

  /** Fetch the current Discussion Hub post (title/body) for the edit dialog. */
  async getHubPostContent(
    trackedId: string,
  ): Promise<{title: string; body: string} | null> {
    try {
      const rsp = await this.request<{
        success: boolean
        data: {title: string; body: string}
      }>(`api/v1/shows/hub-content?trackedId=${encodeURIComponent(trackedId)}`)
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }

  /** Edit the Discussion Hub post body in place. */
  async updateHubPost(
    trackedId: string,
    newBody: string,
  ): Promise<{success: boolean; error?: string}> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/shows/hub-edit',
        {
          method: 'POST',
          body: JSON.stringify({trackedId, newBody}),
        },
      )
      return {success: rsp.success}
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const match = raw.match(/\{.*\}$/)
      let detail = raw
      if (match) {
        try {
          const parsed = JSON.parse(match[0]) as {error?: string}
          if (parsed.error) detail = parsed.error
        } catch {
          // keep the raw message
        }
      }
      return {success: false, error: detail}
    }
  }

  /** Delete the Discussion Hub post from Reddit (the scheduler recreates it
   * on the next sync tick). */
  async deleteHubPost(trackedId: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/shows/hub-delete',
        {
          method: 'POST',
          body: JSON.stringify({trackedId}),
        },
      )
      return rsp.success
    } catch {
      return false
    }
  }

  /** Mark a tracked show as complete (skip future discovery) or active. */
  async setComplete(trackedId: string, isComplete: boolean): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/shows/set-complete',
        {
          method: 'POST',
          body: JSON.stringify({trackedId, isComplete}),
        },
      )
      return rsp.success
    } catch {
      return false
    }
  }

  /**
   * Dev-only: dry-run preview of the posts that would be deleted by the
   * cleanup action (only permitted in the test subreddit).
   */
  async previewDevCleanup(): Promise<DevCleanupRsp | null> {
    try {
      return await this.request<DevCleanupRsp>('api/v1/dev/cleanup')
    } catch {
      return null
    }
  }

  /** Dev-only: permanently delete the app's posts (test subreddit only). */
  async runDevCleanup(): Promise<DevCleanupRsp | null> {
    try {
      return await this.request<DevCleanupRsp>(
        'api/v1/dev/cleanup?confirm=true',
        {
          method: 'POST',
        },
      )
    } catch {
      return null
    }
  }

  /** Get the current tracked show configuration for the Edit Settings dialog. */
  async getTrackedShowSettings(trackedId: string): Promise<{
    show: {
      id: string
      title: string
      year: number
      imageUrl?: string
      network?: string
      source?: string
    }
    season: number
    titleSeason: number | null
    titleTemplate: string
    bodyTemplateOverride: string
    postLeadTimeMinutes: number
    flairTemplateId: string | null
    flairText: string | null
    backfillAiredEpisodes: boolean
    spoilerSynopsis: boolean
    extraImageUrl: string | null
    stickyPosition: number | null
    stickyDurationMinutes: number | null
    isComplete: boolean
    hubPostId: string | null
    subreddit: string
    timezone?: string | null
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
    config: {
      titleTemplate: string
      bodyTemplateOverride: string
      postLeadTimeMinutes: number
      flairTemplateId: string | null
      flairText: string | null
      backfillAiredEpisodes: boolean
      spoilerSynopsis: boolean
      extraImageUrl?: string | null
      extraImageData?: string | null
      stickyPosition?: number | null
      stickyDurationMinutes?: number | null
      isComplete?: boolean
      titleSeason?: number | null
    },
  ): Promise<{success: boolean; error?: string}> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/shows/settings',
        {
          method: 'POST',
          body: JSON.stringify({trackedId, ...config}),
        },
      )
      return {success: rsp.success}
    } catch (err) {
      // Surface the server's reason (e.g. an image upload that failed).
      const raw = err instanceof Error ? err.message : String(err)
      const match = raw.match(/\{.*\}$/)
      let detail = raw
      if (match) {
        try {
          const parsed = JSON.parse(match[0]) as {error?: string}
          if (parsed.error) detail = parsed.error
        } catch {
          // keep the raw message
        }
      }
      return {success: false, error: detail}
    }
  }

  /** Retry a failed post — resets it to "pending" so it re-enters the scheduling pipeline. */
  async retryPost(postId: string): Promise<boolean> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/schedule/retry',
        {
          method: 'POST',
          body: JSON.stringify({postId}),
        },
      )
      return rsp.success
    } catch {
      return false
    }
  }

  /**
   * Clear failed post records for a tracked show. With `resetEpisodes: true`
   * the show's episode records are also wiped and re-synced from the provider
   * (used to purge contaminated episode data).
   */
  async clearFailedPosts(
    trackedShowId: string,
    resetEpisodes = false,
  ): Promise<{cleared: number; episodesReset: number}> {
    try {
      const rsp = await this.request<{
        success: boolean
        cleared: number
        episodesReset: number
      }>('api/v1/schedule/clear-failed', {
        method: 'POST',
        body: JSON.stringify({trackedShowId, resetEpisodes}),
      })
      return {cleared: rsp.cleared ?? 0, episodesReset: rsp.episodesReset ?? 0}
    } catch {
      return {cleared: 0, episodesReset: 0}
    }
  }

  /** Delete ALL failed/retrying post records globally (orphaned + active). */
  async clearAllFailed(): Promise<{deleted: number}> {
    try {
      const rsp = await this.request<{success: boolean; deleted: number}>(
        'api/v1/schedule/clear-all-failed',
        {method: 'POST', body: JSON.stringify({})},
      )
      return {deleted: rsp.deleted ?? 0}
    } catch {
      return {deleted: 0}
    }
  }

  /** Trigger a full provider sync for all tracked shows. */
  async syncAll(): Promise<{showsSynced: number}> {
    try {
      const rsp = await this.request<{success: boolean; showsSynced: number}>(
        'api/v1/sync-all',
        {
          method: 'POST',
        },
      )
      if (rsp.success) return {showsSynced: rsp.showsSynced}
      return {showsSynced: 0}
    } catch {
      return {showsSynced: 0}
    }
  }

  async getSchedule(): Promise<ScheduleItem[]> {
    const rsp = await this.request<{success: boolean; data: ScheduleItem[]}>(
      'api/v1/schedule',
    )
    if (rsp.success) return rsp.data
    return []
  }

  async getSettings(subreddit?: string): Promise<AppSettingsPayload | null> {
    try {
      const query = subreddit
        ? `?subreddit=${encodeURIComponent(subreddit)}`
        : ''
      const rsp = await this.request<{
        success: boolean
        data: AppSettingsPayload
      }>(`api/v1/settings${query}`)
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }

  async saveSettings(
    settings: Record<string, unknown>,
    subreddit?: string,
  ): Promise<boolean> {
    try {
      await this.request('api/v1/settings', {
        method: 'POST',
        body: JSON.stringify({subreddit, settings}),
      })
      return true
    } catch {
      return false
    }
  }

  /** Immediately post an episode discussion thread, bypassing the scheduled
   *  time. Returns false with a message when the post can't be published. */
  async postNow(postId: string): Promise<{success: boolean; message?: string}> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/schedule/post-now',
        {
          method: 'POST',
          body: JSON.stringify({postId}),
        },
      )
      return {success: rsp.success}
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed'
      return {success: false, message}
    }
  }

  /** Re-post an episode whose Reddit post was deleted. */
  async repostPost(
    postId: string,
  ): Promise<{success: boolean; message?: string}> {
    try {
      const rsp = await this.request<{success: boolean}>(
        'api/v1/schedule/repost',
        {
          method: 'POST',
          body: JSON.stringify({postId}),
        },
      )
      return {success: rsp.success}
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed'
      return {success: false, message}
    }
  }

  /** Reconcile storage with Reddit reality — fixes cancelled posts that are actually live. */
  async reconcileShow(
    trackedShowId: string,
    dryRun = false,
  ): Promise<{
    success: boolean
    data?: {fixed: number; cleaned: number; errors: string[]; issues: string[]}
    error?: string
  }> {
    try {
      const rsp = await this.request<{
        success: boolean
        data: {
          fixed: number
          cleaned: number
          errors: string[]
          issues: string[]
        }
      }>('api/v1/schedule/reconcile', {
        method: 'POST',
        body: JSON.stringify({trackedShowId, dryRun}),
      })
      return rsp
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed'
      return {success: false, error: message}
    }
  }

  /** Fetch engagement statistics for a tracked show's posted episodes. */
  async getEpisodeStats(
    trackedId: string,
    season?: number,
  ): Promise<import('../../shared/api.ts').SeasonStats | null> {
    try {
      const params = new URLSearchParams({trackedId})
      if (season !== undefined) params.set('season', String(season))
      const rsp = await this.request<{
        success: boolean
        data: import('../../shared/api.ts').SeasonStats
      }>(`api/v1/stats/episode-stats?${params}`)
      if (rsp.success) return rsp.data
      return null
    } catch {
      return null
    }
  }
}
