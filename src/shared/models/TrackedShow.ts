import type {Show} from './Show.ts'

/**
 * Represents a show that a subreddit or user has chosen to track.
 * Links a Show to subreddit-specific scheduling configuration.
 */
export interface TrackedShow {
  /** Unique identifier for this tracking record. */
  id: string

  /** The show being tracked. */
  show: Show

  /** The subreddit where discussion threads are posted. */
  subreddit: string

  /** Whether tracking is currently active. */
  isActive: boolean

  /** The specific season number being tracked (e.g., 2 for Season 2). */
  season: number

  /**
   * Optional season number shown in POST TITLES, overriding `season`/the
   * episode's real season. Useful for sequel entries whose internal season is
   * 1 but whose franchise season is higher (e.g. "Slay The Gods 2" should
   * render S2E& not S1E&). Discovery/filtering still uses `season`.
   */
  titleSeason?: number

  /** The last episode number that was processed within the tracked season. */
  lastProcessedEpisode?: number

  /** The last season number that was processed. */
  lastProcessedSeason?: number

  /** Custom title template for post (e.g., "[Episode Discussion] {show} S{season}E{episode}"). */
  titleTemplate?: string

  /** Custom body template override for episode discussion posts.
   *  Falls back to the global defaultBodyTemplate in AppSettings when empty. */
  bodyTemplateOverride?: string

  /**
   * Signed offset (in minutes) from air time to when the post goes live:
   * positive = post BEFORE airing (e.g. 30 = 30 min before), negative = post
   * AFTER airing (e.g. -180 = 3 hours after), 0 = at air time. Existing shows
   * keep their positive values unchanged (no migration needed).
   */
  postLeadTimeMinutes: number

  /** Post flair applied to every episode thread AND the Discussion Hub.
   *  Provider id from the subreddit's link-flair templates. */
  flairTemplateId?: string

  /** Human-readable flair text matching flairTemplateId (for display only). */
  flairText?: string

  /**
   * When true, the first discovery of a brand-new tracked show also creates
   * discussion posts for already-aired episodes of the chosen season (backfill).
   * Future episodes behave normally. Defaults to false.
   */
  backfillAiredEpisodes?: boolean

  /**
   * When true, each episode discussion post wraps its synopsis behind Reddit's
   * `>!...!<` spoiler markup, and the Discussion Hub hides episode summaries
   * behind the same markup. Lets moderators publish synopses without spoiling
   * latecomers. Defaults to false (existing shows are unaffected).
   */
  spoilerSynopsis?: boolean

  /**
   * Optional extra picture embedded in every new episode discussion thread
   * (after the episode artwork). An external image URL — uploaded to
   * Reddit's CDN on first use. Empty/undefined = no extra picture.
   */
  extraImageUrl?: string

  /** Reddit post ID (t3_...) of this show's Discussion Hub post, once created. */
  hubPostId?: string

  /** Previous hub post IDs that were replaced. Used by auto-clean to
   *  delete orphaned hubs even if a moderator removed them from the sub
   *  (searchPosts won't find removed posts, but we know the IDs). */
  hubPostHistory?: string[]

  /** Per-show override for the Community Highlight slot that live episode
   *  threads are pinned to (1-4). Falls back to slot 1. */
  stickyPosition?: 1 | 2 | 3 | 4

  /** Per-show override for how long a live episode thread stays pinned, in
   *  minutes measured from air time. When unset, the episode's runtime plus a
   *  15-minute buffer is used. Set to 0 to opt this show out of pinning. */
  stickyDurationMinutes?: number

  /** Hash of the last hub body written, to avoid redundant edits every tick. */
  hubBodyHash?: string

  /** True while the Discussion Hub is currently pinned to Community
   *  Highlights by the app. Lets the scheduler release the pin exactly once
   *  when hub auto-sticky is turned off, instead of calling Reddit every
   *  tick. */
  hubPinned?: boolean

  /**
   * When true, the show has been marked as complete (all episodes aired,
   * provider status = Ended). The scheduler skips episode discovery for
   * completed shows to conserve API quota.
   * Can be set automatically during sync or manually by the moderator.
   */
  isComplete?: boolean

  /**
   * Per-season tracking configuration. When a show has multiple seasons
   * being tracked simultaneously (e.g. Season 1 still wrapping up while
   * Season 2 has started), each season can have its own lead time, title
   * template, flair, etc.
   *
   * Keys are season numbers (as strings). The root-level `season`,
   * `postLeadTimeMinutes`, etc. serve as defaults for any season not
   * present in this map.
   */
  trackedSeasons?: Record<
    string,
    {
      season: number
      titleSeason?: number
      postLeadTimeMinutes?: number
      titleTemplate?: string
      flairTemplateId?: string
      flairText?: string
      backfillAiredEpisodes?: boolean
      spoilerSynopsis?: boolean
      isActive?: boolean
      isComplete?: boolean
    }
  >

  /** When tracking was first started. */
  createdAt: Date

  /** When this tracking record was last updated. */
  updatedAt: Date
}
