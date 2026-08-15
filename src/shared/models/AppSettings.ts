/**
 * Global application settings stored at the subreddit or app level.
 * These control the default behavior of the EpisodeScheduler app.
 */
export interface AppSettings {
  /** Unique identifier for this settings record. */
  id: string

  /** The subreddit these settings apply to. */
  subreddit: string

  /** Default lead time in minutes before airing to create a post. */
  defaultPostLeadTimeMinutes: number

  /** Maximum number of posts to create per scheduling tick. */
  maxPostsPerTick: number

  /** Interval in minutes between scheduling checks. */
  scheduleCheckIntervalMinutes: number

  /** Whether scheduling is globally enabled. */
  schedulingEnabled: boolean

  /** Interval between automatic episode-data syncs (in hours). */
  autoSyncIntervalHours: number

  /** Notify moderators when a scheduled post fails. */
  notifyFailedPosts: boolean

  /** Notify moderators when a show's schedule changes. */
  notifyScheduleChanges: boolean

  /** Notify moderators when a data provider has an outage. */
  notifyProviderOutages: boolean

  /** IANA timezone for the subreddit (e.g. "America/New_York"). Used to display
   *  air times in the correct local time in discussion posts. Defaults to "UTC". */
  timezone: string

  /** Custom flair template for discussion posts. */
  postFlairText?: string

  /** Flair template ID for the Reddit API. */
  postFlairTemplateId?: string

  /** Default post title template. */
  defaultTitleTemplate: string

  /** Whether to post a sticky comment on new discussion threads. */
  stickyCommentEnabled: boolean

  /** Template for the sticky comment body. */
  stickyCommentTemplate?: string

  /** When settings were first saved. */
  createdAt: Date

  /** When settings were last updated. */
  updatedAt: Date
}
