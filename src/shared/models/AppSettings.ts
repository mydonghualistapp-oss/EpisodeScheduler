/**
 * Global application settings stored at the subreddit or app level.
 * These control the default behavior of the EpisodeScheduler app.
 */
export interface AppSettings {
  /** Unique identifier for this settings record. */
  id: string

  /** The subreddit these settings apply to. */
  subreddit: string

  /** Default signed offset (minutes) from air time to when the post goes live:
   *  positive = post before airing, negative = post after airing, 0 = at air
   *  time. */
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

  /** Default post body template. Uses {variable} syntax like the title template. */
  defaultBodyTemplate: string

  /** Whether to post a sticky comment on new discussion threads. */
  stickyCommentEnabled: boolean

  /** Template for the sticky comment body. */
  stickyCommentTemplate?: string

  /** Whether to automatically pin live/upcoming episode discussion posts to
   *  Community Highlights (slot 1). Defaults to true. Backfill (already-aired)
   *  episodes are never pinned regardless of this setting. */
  autoStickyPosts?: boolean

  /** Whether to automatically pin each show's Discussion Hub to Community
   *  Highlights. Defaults to true. Moderators who want to keep their own
   *  pinned posts can turn this off, which also releases an existing hub pin. */
  autoStickyHub?: boolean

  /** Whether to automatically distinguish episode posts as moderator. */
  autoDistinguishPosts?: boolean

  /** Whether to label every app-created post (episode threads and Discussion
   *  Hubs) as a spoiler. Defaults to false. */
  markPostsAsSpoiler?: boolean

  /** When settings were first saved. */
  createdAt: Date

  /** When settings were last updated. */
  updatedAt: Date
}
