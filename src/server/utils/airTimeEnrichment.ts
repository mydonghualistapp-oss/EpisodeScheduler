/**
 * Cross-provider air-time enrichment, shared by SyncWorker and EpisodeWorker.
 *
 * SIMKL stores many donghua dates as midnight placeholders with no real air
 * time. AnimeSchedule (the anime/donghua specialist) knows the actual weekly
 * broadcast slot — this matches the tracked show by title, applies the slot's
 * air time + recomputed UTC instant to every episode that lacks one, and
 * backfills the show's broadcast timezone when it's still unknown.
 *
 * Never throws — a failure simply leaves the episodes as the source provider
 * returned them. Callers persist `trackedShow` and the episodes themselves.
 */

import type {Episode} from '../../shared/models/Episode.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'

/** Bump when the enrichment's instant computation changes. Stored episodes
 * with an older (or missing) airTimeVersion are re-enriched on the next sync
 * instead of carrying forward their stale air time. */
export const AIR_TIME_ENRICHMENT_VERSION = 1

/** Per-show title backoff for failed/no-match AnimeSchedule searches — the
 * endpoint sometimes 500s (e.g. on accented queries), and a no-match means
 * the show isn't on AnimeSchedule at all. Neither should be retried on every
 * tick; each search can take 2-3s before it fails. */
const searchBackoffUntil = new Map<string, number>()
const SEARCH_BACKOFF_MS = 10 * 60 * 1000

/** Extract the bare provider ID from the internal show ID (backward compat). */
function extractExternalIdFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  if (idx < 0) return showId
  return showId.slice(idx + 1)
}

/** Strip trailing season markers so a failing verbose title search can be
 * retried with the base title ("Swallowed Star 4th Season" → "Swallowed Star"). */
function stripSeasonSuffix(title: string): string {
  return title
    .replace(/\s+\d+(st|nd|rd|th)\s+season$/i, '')
    .replace(/\s+season\s+\d+$/i, '')
    .replace(/\s+[ivx]+$/i, '')
    .replace(/\s+\d+$/i, '')
    .trim()
}

export async function enrichEpisodesAirTimeFromAnimeSchedule(
  trackedShow: TrackedShow,
  episodes: Episode[],
): Promise<void> {
  if (episodes.length === 0) return
  const asProvider = providerRegistry.getProvider('AnimeSchedule')
  if (!asProvider) return
  const showTitle = trackedShow.show.title?.trim()
  if (!showTitle) return

  try {
    const now = Date.now()
    const backoffUntil = searchBackoffUntil.get(showTitle) ?? 0
    if (now < backoffUntil) return

    // AnimeSchedule's search endpoint sometimes 500s on verbose titles
    // (e.g. "Swallowed Star 4th Season") — retry once with the base title.
    let results = await asProvider.searchShows(showTitle)
    if (results.length === 0) {
      const base = stripSeasonSuffix(showTitle)
      if (base !== showTitle) {
        results = await asProvider.searchShows(base)
      }
    }
    if (results.length === 0) {
      // No AnimeSchedule match, or the search endpoint is erroring (it
      // sometimes returns 500). Back off so this isn't retried every tick.
      searchBackoffUntil.set(showTitle, now + SEARCH_BACKOFF_MS)
      return
    }
    // Prefer an exact title match; then a result containing the full show
    // title; then a result whose title the show title contains; else first.
    const lower = showTitle.toLowerCase()
    const match =
      results.find(r => r.show.title?.toLowerCase() === lower) ??
      results.find(r => r.show.title?.toLowerCase().includes(lower)) ??
      results.find(r => lower.includes(r.show.title?.toLowerCase() ?? '')) ??
      results[0]
    if (!match) return
    const route =
      match.show.externalId ?? extractExternalIdFromShowId(match.show.id)
    if (!route) return

    const asEpisodes = await asProvider.getEpisodes(route)
    const slot = asEpisodes[0]
    if (!slot?.airTime) return

    let changed = 0
    // The AnimeSchedule slot is the authoritative broadcast instant: its
    // airDate/airTime are the UTC components of the real air time. SIMKL's
    // donghua placeholder dates are typically the day AFTER the real broadcast
    // (e.g. "2026-08-20T00:00:00+09:00" for an Aug 19 airing), so building the
    // instant from the episode's own date would shift everything by a day.
    // Base it on the slot instead, assuming the same weekly cadence
    // AnimeSchedule itself uses (+7 days / +1 episode) when projecting ahead.
    const slotMs = new Date(`${slot.airDate}T${slot.airTime}:00Z`).getTime()
    const WEEK_MS = 7 * 86_400_000
    for (const ep of episodes) {
      if (ep.airTime) continue
      ep.airTime = slot.airTime
      if (!Number.isNaN(slotMs)) {
        const weekOffset = (ep.episodeNumber ?? 1) - (slot.episodeNumber ?? 1)
        ep.airDateTimeUtc = new Date(
          slotMs + weekOffset * WEEK_MS,
        ).toISOString()
        ep.airTimeVersion = AIR_TIME_ENRICHMENT_VERSION
      }
      changed++
    }

    // Backfill the broadcast timezone from the AnimeSchedule match when the
    // tracked show has none — AnimeSchedule knows donghua (China) vs anime
    // (Japan), so air times render with a correct local label.
    if (!trackedShow.show.timezone && match.show.timezone) {
      trackedShow.show.timezone = match.show.timezone
      trackedShow.show.updatedAt = new Date()
    }

    console.log(
      `[AirTime] Enriched "${showTitle}": ${changed} episode(s) with slot ${slot.airTime} ` +
        `(from AnimeSchedule "${match.show.title}", tz=${match.show.timezone ?? 'none'})`,
    )
  } catch (err) {
    console.warn(
      `[AirTime] Enrichment skipped for "${showTitle}": ` +
        (err instanceof Error ? err.message : String(err)),
    )
  }
}
