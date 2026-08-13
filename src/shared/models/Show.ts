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

  /** Status of the show (e.g., "Running", "Ended", "To Be Determined"). */
  status?: string

  /** Genres as an array of strings (e.g., ["Drama", "Sci-Fi"]). */
  genres?: string[]

  /** Animation studios (e.g., ["Shenman Entertainment"]). Provider-dependent. */
  studios?: string[]

  /** Production companies / producers (e.g., ["Tencent Penguin Pictures"]). Provider-dependent. */
  producers?: string[]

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