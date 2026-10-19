/** Generic error detail for all responses. */
export type ErrorRsp = {error: string; status: number}

/** Search shows request query parameter. */
export type SearchShowsReq = {q: string}

/** A single show result from the search endpoint. */
export type SearchShowsResult = {
  id: string
  title: string
  year: number
  imageUrl?: string
  summary?: string
  network?: string
  status?: string
  genres?: string[]
  type?: string
  source?: string
}

/** Search shows response. */
export type SearchShowsRsp =
  | {
      success: true
      data: SearchShowsResult[]
      providerStatus?: {total: number; succeeded: number; failed: number}
    }
  | ErrorRsp

/** A single season result from the seasons endpoint. */
export type SeasonResult = {
  seasonNumber: number
  episodeCount: number
  premiereDate: string
  endDate: string | null
  name: string | null
}

/** Schedule override — manual air date/time when provider data is wrong. */
export type ScheduleOverride = {
  airDate: string
  airTime?: string
}

/** Track a show request body. */
export type TrackShowReq = {
  show: SearchShowsResult
  subreddit: string
  season: number
  /** Optional season number shown in post titles (franchise season override). */
  titleSeason?: number | null
  /** Signed offset (minutes) from air time: positive = post before airing,
   *  negative = post after airing, 0 = at air time. */
  postLeadTimeMinutes?: number
  titleTemplate?: string
  /** Per-show body template override (empty = use global default). */
  bodyTemplateOverride?: string
  /** Post flair template id applied to all episode threads + the hub. */
  flairTemplateId?: string
  /** Human-readable flair text (for display). */
  flairText?: string
  backfillAiredEpisodes?: boolean
  /** Hide episode synopses behind `>!...!<` in posts and the hub. */
  spoilerSynopsis?: boolean
  /** Extra picture URL embedded in every new discussion thread (empty = none). */
  extraImageUrl?: string
  /** File-picker upload (base64 data URL) — uploaded server-side, then stored as the URL. */
  extraImageData?: string
  /** Community Highlight slot (1-4) live episode threads are pinned to. */
  stickyPosition?: number | null
  /** Minutes after air time before the thread is unpinned (0 = never pin). */
  stickyDurationMinutes?: number | null
  scheduleOverride?: ScheduleOverride
}

/** Track a show response. */
export type TrackShowRsp =
  | {success: true; id: string; episodesFound: number}
  | ErrorRsp

/** List tracked shows response. */
export type TrackedShowItem = {
  id: string
  showId: string
  title: string
  year: number
  imageUrl?: string
  network?: string
  isActive: boolean
  isComplete?: boolean
  season: number
}

export type ListTrackedShowsRsp =
  | {success: true; data: TrackedShowItem[]}
  | ErrorRsp

/** Untrack a show response. */
export type UntrackShowRsp = {success: true} | ErrorRsp

/** Upcoming episode preview from the provider. */
export type UpcomingEpisodePreview = {
  episodeNumber: number
  title: string
  airDate: string
  airTime?: string
  isAired: boolean
  /** Precise UTC air instant — used for timezone-correct display. */
  airDateTimeUtc?: string
  /** IANA timezone of the show's broadcast (e.g. "Asia/Shanghai"). */
  showTimezone?: string
  /** Where the air time came from: "AnimeSchedule" (weeklyAirSlot),
   * "SIMKL", "TVMaze", etc.  Displayed in the track config dialog. */
  airTimeSource?: string
}

/** An episode with its post status for the dashboard grid. */
export type EpisodeWithStatus = {
  episodeId: string
  episodeNumber: number
  seasonNumber: number
  title: string
  /** A brief summary/synopsis of the episode (for the hub summary column). */
  summary?: string
  airDate: string
  airTime?: string
  /** Precise UTC air instant — used for timezone-correct time display. */
  airDateTimeUtc?: string
  isAired: boolean
  /** Post status from ScheduledPost (null = no post scheduled yet) */
  postStatus: ScheduledPostStatusForUI | null
  /** Reddit post URL if posted */
  redditPostId?: string
  /** Scheduled post time (ISO) */
  scheduledAt?: string
  /** Error message if failed */
  errorMessage?: string
  /** True when the episode air date moved later and the post was rescheduled. */
  delayed?: boolean
  /** Tracked show ID for retry */
  trackedShowId: string
  /** ScheduledPost ID (used for retry/edit/delete actions) */
  postId?: string
  /** Number of posted records for this episode (1 = normal, >1 = duplicate) */
  duplicateCount?: number
}

export type ScheduledPostStatusForUI =
  | 'pending'
  | 'scheduled'
  | 'posting'
  | 'posted'
  | 'retrying'
  | 'failed'
  | 'cancelled'
  | 'archived'

/** Engagement stats for a single episode's Reddit post. */
export type EpisodeStats = {
  episodeId: string
  seasonNumber: number
  episodeNumber: number
  title: string
  /** Net score (upvotes − downvotes). */
  score: number
  /** Number of comments on the Reddit post. */
  numberOfComments: number
  /** When we last fetched these stats (ISO). */
  fetchedAt: string
  /** Reddit post ID that was queried. */
  redditPostId: string
}

/** Season-level aggregated statistics. */
export type SeasonStats = {
  seasonNumber: number
  episodesAired: number
  totalEpisodes: number
  totalScore: number
  totalComments: number
  averageScore: number
  averageComments: number
  /** Episode with highest score. */
  mostEngagingEpisode?: {episodeNumber: number; title: string; score: number}
  /** Episode with most comments. */
  mostDiscussedEpisode?: {
    episodeNumber: number
    title: string
    numberOfComments: number
  }
  /** Per-episode breakdown. */
  episodes: EpisodeStats[]
}

/** Response from the episode stats endpoint. */
export type EpisodeStatsRsp = {success: true; data: SeasonStats} | ErrorRsp

/** Upcoming schedule item. */
export type ScheduleItem = {
  id: string
  title: string
  showTitle: string
  seasonNumber: number
  episodeNumber: number
  scheduledAt: string
  status: string
}

/** Get schedule response. */
export type GetScheduleRsp = {success: true; data: ScheduleItem[]} | ErrorRsp

/** Clear failed posts / reset episodes response. */
export type ClearFailedPostsRsp =
  | {success: true; cleared: number; episodesReset: number}
  | ErrorRsp

/** Sync-all response. */
export type SyncAllRsp = {success: true; showsSynced: number} | ErrorRsp

/** Sync status for the dashboard. */
export type SyncStatusData = {
  lastSyncAt: string | null
  lastSyncCount: number
  lastSyncError: string | null
}

/**
 * Public countdown item — deliberately minimal, safe for non-moderators.
 * Contains only publicly-known schedule info (show title, episode, air time).
 * No tracked-show IDs, no settings, no post templates, no schedule records.
 */
export type PublicCountdownItem = {
  showTitle: string
  showYear: number
  network: string
  type: string
  seasonNumber: number
  episodeNumber: number
  episodeTitle: string
  /** Exact UTC air instant. */
  airDateTimeUtc: string
  /** When the discussion post goes live = air time − signed postLeadMinutes. */
  postAtUtc: string
  /** Signed offset in minutes: positive = post before airing, negative =
   *  post after airing, 0 = at air time. */
  postLeadMinutes: number
  /** Actual status of the post record for this episode (null = none yet).
   *  Only 'posted' means the thread really exists — the countdown uses this
   *  instead of trusting the postAtUtc forecast alone. */
  postStatus?: ScheduledPostStatusForUI | null
  /** Real scheduled post time (ISO) from the stored post record — reflects
   *  the actual thread time, so the countdown is honest about when it goes up
   *  even when the offset was recently changed. */
  postScheduledAt?: string
}

/** Public countdowns response (no auth required — public custom post). */
export type PublicCountdownsRsp =
  | {success: true; data: PublicCountdownItem[]}
  | ErrorRsp

/** Public session info — only reveals the caller's own moderator status. */
export type PublicSessionRsp =
  | {success: true; isModerator: boolean; subreddit: string}
  | ErrorRsp

/** Installed app info — the version actually running in the community. */
export type AppInfoRsp = {
  success: true
  version: string
  slug: string
  subreddit: string
}

/** Settings payload. */
export type AppSettingsPayload = {
  defaultPostLeadTimeMinutes: number
  maxPostsPerTick: number
  scheduleCheckIntervalMinutes: number
  schedulingEnabled: boolean
  timezone: string
  autoSyncIntervalHours: number
  notifyFailedPosts: boolean
  notifyScheduleChanges: boolean
  notifyProviderOutages: boolean
  defaultTitleTemplate: string
  defaultBodyTemplate: string
  stickyCommentEnabled: boolean
  autoStickyPosts: boolean
  autoStickyHub: boolean
  postFlairText?: string
  postFlairTemplateId?: string
  markPostsAsSpoiler: boolean
}

/** Get settings response. */
export type GetSettingsRsp =
  | {success: true; data: AppSettingsPayload}
  | ErrorRsp

/** Update settings request. */
export type UpdateSettingsReq = {
  subreddit: string
  settings: Partial<AppSettingsPayload>
}

/** Update settings response. */
export type UpdateSettingsRsp =
  | {success: true; data: AppSettingsPayload}
  | ErrorRsp

export type Endpoint = (typeof Endpoint)[keyof typeof Endpoint]
export const Endpoint = {
  SearchShows: 'api/v1/shows/search',
  TrackShow: 'api/v1/shows/track',
  ListTracked: 'api/v1/shows/tracked',
  UntrackShow: 'api/v1/shows/untrack',
  DeleteShow: 'api/v1/shows/delete',
  HubContent: 'api/v1/shows/hub-content',
  HubEdit: 'api/v1/shows/hub-edit',
  HubDelete: 'api/v1/shows/hub-delete',
  Seasons: 'api/v1/shows/seasons',
  SyncAll: 'api/v1/sync-all',
  SyncStatus: 'api/v1/sync-status',
  DashboardSummary: 'api/v1/dashboard',
  GetSchedule: 'api/v1/schedule',
  TriggerSchedule: 'api/v1/schedule/trigger',
  Settings: 'api/v1/settings',
  OnAppInstall: 'internal/on/app/install',
  OnMenuNewPost: 'internal/on/menu/new-post',
  ScheduleTick: 'internal/on/schedule-tick',
  EpisodeScheduleTick: 'internal/scheduler/episode-tick',
  // Public (no auth) endpoints — safe read-only data for the public dashboard post.
  PublicCountdowns: 'api/public/countdowns',
  PublicSession: 'api/public/session',
} as const

export const EndpointMethod = {
  [Endpoint.SearchShows]: 'GET',
  [Endpoint.TrackShow]: 'POST',
  [Endpoint.ListTracked]: 'GET',
  [Endpoint.UntrackShow]: 'POST',
  [Endpoint.DeleteShow]: 'POST',
  [Endpoint.HubContent]: 'GET',
  [Endpoint.HubEdit]: 'POST',
  [Endpoint.HubDelete]: 'POST',
  [Endpoint.Seasons]: 'GET',
  [Endpoint.SyncAll]: 'POST',
  [Endpoint.SyncStatus]: 'GET',
  [Endpoint.DashboardSummary]: 'GET',
  [Endpoint.GetSchedule]: 'GET',
  [Endpoint.TriggerSchedule]: 'POST',
  [Endpoint.Settings]: 'GET',
  [Endpoint.OnAppInstall]: 'POST',
  [Endpoint.OnMenuNewPost]: 'POST',
  [Endpoint.ScheduleTick]: 'POST',
  [Endpoint.EpisodeScheduleTick]: 'POST',
  [Endpoint.PublicCountdowns]: 'GET',
  [Endpoint.PublicSession]: 'GET',
} as const satisfies {[endpoint: string]: 'GET' | 'POST'}

/**
 * The developer/test subreddit where dev-only tooling is allowed.
 * Must match `devvit.json` → `dev.subreddit`. The "Delete Test Posts" action
 * is only surfaced in this subreddit (and in local dev/playtest, where the
 * current subreddit resolves to an empty string) so it never appears in other
 * subreddits once the app is published.
 */
export const TEST_SUBREDDIT = 'episodescheduler_dev'

/** Response from the dev-only cleanup endpoint (dry-run or confirmed delete). */
export type DevCleanupRsp =
  | {
      success: true
      mode: 'dry-run' | 'delete'
      summary: string
      /** dry-run only: number of posts that would be deleted */
      matched?: number
      /** delete only: number of posts deleted */
      deleted?: number
      /** delete only: posts already removed from Reddit (stale records) */
      alreadyGone?: number
      /** delete only: posts the app cannot delete (not its own post) */
      notAuthor?: number
      /** delete only: errors encountered during deletion */
      errors?: number
      /** delete only: ScheduledPost records deleted from storage */
      recordsCleaned?: number
      /** dry-run only */
      fromDb?: number
      /** dry-run only */
      fromReddit?: number
      /** delete only */
      totalFound?: number
      posts?: {id: string; title: string}[]
    }
  | ErrorRsp
