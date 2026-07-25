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

  /** The last season number that was processed. */
  lastProcessedSeason?: number

  /** The last episode number that was processed. */
  lastProcessedEpisode?: number

  /** Custom title template for post (e.g., "[Episode Discussion] {show} S{season}E{episode}"). */
  titleTemplate?: string

  /** How long before airing to create the post (in minutes). Defaults to 60. */
  postLeadTimeMinutes: number

  /** When tracking was first started. */
  createdAt: Date

  /** When this tracking record was last updated. */
  updatedAt: Date
}