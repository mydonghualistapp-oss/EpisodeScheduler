/**
 * Calendar Resolver type definitions.
 *
 * The Calendar Resolver is the single boundary for resolving episode calendar
 * data from providers. Nobody downstream calls a calendar provider directly.
 *
 * These types define the shapes exchanged between providers, the resolver,
 * and the Redis cache.
 */

import type {Show} from '../../../shared/models/Show.ts'

// ── CalendarEntry ──────────────────────────────────────────

/**
 * A resolved calendar entry for a single episode.
 * Deliberately shaped to map 1:1 to the Episode model —
 * calendarToEpisode() is a thin pass-through, not a re-mapping.
 */
export interface CalendarEntry {
  /** Season number from the primary provider. */
  seasonNumber: number

  /** Episode number from the primary provider. */
  episodeNumber: number

  /** Episode title from the primary provider. */
  title: string

  /** Provider's episode external ID. */
  externalId: string

  /** Calendar date (YYYY-MM-DD). Authoritative day of airing. */
  airDate: string

  /** Air time (HH:MM, 24h) in the show's local timezone.
   *  Undefined when no time source is available. */
  airTime?: string

  /** IANA timezone of the broadcast. Travels with airTime. */
  timezone?: string

  /** Resolved UTC instant. Computed from airDate + airTime + timezone.
   *  Undefined when airTime is missing. */
  airDateTimeUtc?: string

  /** Whether the episode has aired. From the provider's own flag,
   *  NEVER computed from airDateTimeUtc. */
  isAired: boolean

  /** Runtime in minutes, if available. */
  runtime?: number

  /** Episode summary, if available. */
  summary?: string

  /** Image URL, if available. */
  imageUrl?: string

  /** Full-resolution image URL (e.g. TVMaze `original`), used for post
   *  artwork. Without this, posts fall back to the medium thumbnail. */
  originalImageUrl?: string

  // ── Source tracking (for debugging) ─────────────────────

  /** Which provider provided the calendar DATE. */
  dateSource: string

  /** Which provider provided the air TIME. */
  timeSource: string

  /** How reliable this entry's air time data is. */
  resolutionConfidence: 'high' | 'medium' | 'low'
}

// ── ResolvedCalendar ───────────────────────────────────────

/**
 * A resolved calendar for an entire show.
 * Stored in Redis as a single JSON blob at key `calendar:{showId}`.
 */
export interface ResolvedCalendar {
  /** The show this calendar belongs to. */
  showId: string

  /** All episodes resolved from the best available providers. */
  entries: CalendarEntry[]

  /** Whether the calendar is fully resolved, partially degraded,
   *  or serving stale data. */
  resolutionStatus: 'complete' | 'partial' | 'stale'

  /** Which provider provided the calendar DATE for each entry.
   *  Key: "S{season}E{episode}", Value: provider name. */
  dateSource: Record<string, string>

  /** Which provider provided the air TIME for each entry. */
  timeSource: Record<string, string>

  /** The weeklyAirSlot snapshot used for time resolution.
   *  Stored so we can detect when the slot changes on next Tier 2 check. */
  weeklyAirSlot?: Show['weeklyAirSlot']

  /** When this calendar was last fully resolved. */
  resolvedAt: string

  /** Which providers were consulted during resolution. */
  providersConsulted: string[]

  /** Warnings from resolution (partial failures, degraded entries). */
  warnings: string[]

  /**
   * Fingerprint of the raw provider response used for Tier 2 comparison.
   * This is the provider-specific hash of fields relevant to calendar
   * comparison (externalId, airDate, isAired, plus provider-owned time
   * fields). Comparing fingerprints avoids mixing provider input with
   * resolver output.
   */
  providerFingerprint: string
}

// ── Provider Fingerprint ───────────────────────────────────

/**
 * Raw fields extracted from the provider response, used to build
 * the providerFingerprint. These are the provider-owned fields
 * that determine whether the calendar needs re-resolution.
 */
export interface ProviderCalendarSnapshot {
  /** Which provider provided these episodes. */
  provider: string

  /** Raw episode data as returned by the provider. */
  episodes: Array<{
    externalId: string
    seasonNumber: number
    episodeNumber: number
    airDate: string
    isAired: boolean
    /** TVMaze's airstamp (UTC ISO). Undefined for other providers. */
    airstamp?: string
    /** TVMaze's raw airtime string. Undefined for other providers. */
    airtime?: string
    /** AnimeSchedule's airingStatus. Undefined for other providers. */
    airingStatus?: string
  }>
}

/**
 * Compute a deterministic fingerprint from a ProviderCalendarSnapshot.
 * Two snapshots with identical content produce the same fingerprint.
 * The fingerprint is a simple string hash — fast to compute and compare.
 */
export function computeFingerprint(snapshot: ProviderCalendarSnapshot): string {
  // Sort episodes by season+episode for stable ordering
  const sorted = snapshot.episodes
    .slice()
    .sort((a, b) =>
      a.seasonNumber !== b.seasonNumber
        ? a.seasonNumber - b.seasonNumber
        : a.episodeNumber - b.episodeNumber,
    )

  // Build a canonical string from the provider-owned fields
  const parts: string[] = [snapshot.provider]
  for (const ep of sorted) {
    parts.push(
      `${ep.externalId}:${ep.seasonNumber}:${ep.episodeNumber}:${ep.airDate}:${ep.isAired}` +
        (ep.airstamp ? `:a=${ep.airstamp}` : '') +
        (ep.airtime ? `:t=${ep.airtime}` : '') +
        (ep.airingStatus ? `:s=${ep.airingStatus}` : ''),
    )
  }

  // FNV-1a hash
  let h = 2166136261
  const str = parts.join('|')
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

// ── Cache TTL helpers ──────────────────────────────────────

/**
 * Determine cache TTL based on show state.
 * Devvit Redis doesn't support key-level TTL — staleness is
 * checked in application code against resolvedAt.
 */
export function getCacheTtlMs(
  _show: Show,
  nextEpisodeAirDate?: string,
  isComplete?: boolean,
): number {
  // Completed shows: 7 days — calendar is frozen, nothing new to discover.
  if (isComplete) return 7 * 24 * 3600_000

  if (nextEpisodeAirDate) {
    const daysUntilNext =
      (new Date(nextEpisodeAirDate).getTime() - Date.now()) / 86_400_000
    // Active, next episode within 7 days: 6 hours
    if (daysUntilNext <= 7) return 6 * 3600_000
    // Active, next episode > 7 days away: 24 hours
    return 24 * 3600_000
  }

  // No upcoming episodes info: default 6 hours
  return 6 * 3600_000
}

/**
 * Get fallback provider name for a given primary provider.
 */
export function getFallbackProvider(primaryName: string): string | null {
  switch (primaryName) {
    case 'SIMKL':
      return 'AnimeSchedule'
    case 'TVMaze':
      return 'TVDB'
    case 'TVDB':
      return 'SIMKL'
    default:
      return null
  }
}
