/**
 * Core model representing a TV show, anime, donghua, or any episodic series.
 * This is the source-of-truth model for show metadata retrieved from an external API (e.g., TVMaze).
 * The rest of the app should NOT know what provider sourced this data.
 */
export interface Show {
  /** Unique internal identifier (e.g., "tvmaze-123", "animeschedule-abc"). */
  id: string

  /** The official title of the show. */
  title: string

  /** Year the show first aired (e.g., 2024). */
  year: number

  /** URL or path to the show's poster/cover image. */
  imageUrl?: string

  /** A short synopsis or description of the show. */
  summary?: string

  /** Network or streaming platform (e.g., "Netflix", "Crunchyroll", "HBO"). */
  network?: string

  /** IANA timezone of the primary broadcast (e.g., "America/New_York",
   *  "Asia/Shanghai", "Asia/Tokyo"). Used so discussion posts show the air
   *  time in the show's own timezone with a label (e.g. "9:00 PM EDT") rather
   *  than the subreddit's. Provider-dependent; undefined when unknown. */
  timezone?: string

  /** Status of the show (e.g., "Running", "Ended", "To Be Determined"). */
  status?: string

  /** Genres as an array of strings (e.g., ["Drama", "Sci-Fi"]). */
  genres?: string[]

  /** Animation studios (e.g., ["Shenman Entertainment"]). Provider-dependent. */
  studios?: string[]

  /** Production companies / producers (e.g., ["Tencent Penguin Pictures"]). Provider-dependent. */
  producers?: string[]

  /** Writer credits (e.g., ["Chris Mundy", "Damon Lindelof"]). Provider-dependent (TVMaze). */
  writers?: string[]

  /** Director credits (e.g., ["James Hawes"]). Provider-dependent (TVMaze). */
  directors?: string[]

  /** External site links (official site, social, streaming platforms).
   *  e.g. AniList externalLinks: [{label: "Tencent Video", url: "https://..."}]. */
  externalLinks?: {label: string; url: string}[]

  /** Streaming/watch links (platform video links).
   *  e.g. AniList streamingEpisodes deduped by site. */
  streamingLinks?: {label: string; url: string}[]

  /** ISO 639-1 language code (e.g., "en", "ja"). */
  language?: string

  /** Content type hint (e.g., "anime", "tv", "web series"). */
  type?: string

  /** Source provider name shown in the UI (e.g., "TVMaze", "AnimeSchedule"). */
  source?: string

  /**
   * Provider-specific external identifier (e.g., "355" for TVMaze show 355,
   * "swallowed-star" for an AnimeSchedule route).
   *
   * Workers call provider.getEpisodes(show.externalId) instead of parsing the
   * internal `id` with regex, making the system provider-agnostic.
   *
   * When unset, callers fall back to stripping the prefix from `id` for
   * backward compatibility (e.g., "tvmaze-355" → "355").
   */
  externalId?: string

  /** When this record was first saved. */
  createdAt: Date

  /** When this record was last updated. */
  updatedAt: Date
}
