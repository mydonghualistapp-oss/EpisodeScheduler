/**
 * Core model representing a single episode of a show.
 */
export interface Episode {
  /** Unique identifier for this episode record. */
  id: string

  /** Show ID this episode belongs to. */
  showId: string

  /** External API identifier for this episode (e.g., TVMaze episode ID). */
  externalId: string

  /** Season number (e.g., 1, 2, 3...). */
  seasonNumber: number

  /** Episode number within its season (e.g., 1, 2, 3...). */
  episodeNumber: number

  /** The title of this specific episode. */
  title: string

  /** The episode's air date in ISO 8601 format (e.g., "2024-03-17"). */
  airDate: string

  /** The air time if available (e.g., "21:00"). */
  airTime?: string

  /** Precise air date+time as a UTC ISO string, when timezone is known.
   * Prefer this over airDate+airTime for scheduling comparisons. */
  airDateTimeUtc?: string

  /** Version of the cross-provider air-time enrichment that produced
   * airTime/airDateTimeUtc. Stale entries (older or missing version) are
   * re-enriched on the next sync after the enrichment logic changes. */
  airTimeVersion?: number

  /** A brief summary or synopsis of the episode. */
  summary?: string

  /** Runtime in minutes. */
  runtime?: number

  /** URL to the episode's still image (medium, for UI). */
  imageUrl?: string

  /** Full-resolution URL to the episode's still image (for post artwork). */
  originalImageUrl?: string

  /** Whether this episode has aired (true) or is scheduled (false). */
  isAired: boolean

  /** When this record was first saved. */
  createdAt: Date

  /** When this record was last updated. */
  updatedAt: Date
}
