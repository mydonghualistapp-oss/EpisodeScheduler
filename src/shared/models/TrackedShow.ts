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
   * render S2E… not S1E…). Discovery/filtering still uses `season`.
   */
  titleSeason?: number

  /** The last episode number that was processed within the tracked season. */
  lastProcessedEpisode?: number

  /** The last season number that was processed. */
  lastProcessedSeason?: number

  /** Custom title template for post (e.g., "[Episode Discussion] {show} S{season}E{episode}"). */
  titleTemplate?: string

  /** How long before airing to create the post (in minutes). Defaults to 60. */
  postLeadTimeMinutes: number

  /** Whether the created discussion thread should be stickied as the subreddit's announcement. */
  stickyPost: boolean

  /** Whether the discussion thread should be created in contest mode. */
  contestMode: boolean

  /** Number of days after posting before the thread is auto-locked. null/undefined = never lock. */
  lockAfterDays?: number | null

  /**
   * When true, the first discovery of a brand-new tracked show also creates
   * discussion posts for already-aired episodes of the chosen season (backfill).
   * Future episodes behave normally. Defaults to false.
   */
  backfillAiredEpisodes?: boolean

  /** Reddit post ID (t3_...) of this show's Discussion Hub post, once created. */
  hubPostId?: string

  /** Hash of the last hub body written, to avoid redundant edits every tick. */
  hubBodyHash?: string

  /** When tracking was first started. */
  createdAt: Date

  /** When this tracking record was last updated. */
  updatedAt: Date
}
