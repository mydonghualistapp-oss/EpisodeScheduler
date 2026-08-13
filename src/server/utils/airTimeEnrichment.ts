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

/** Extract the bare provider ID from the internal show ID (backward compat). */
function extractExternalIdFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  if (idx < 0) return showId
  return showId.slice(idx + 1)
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
    const results = await asProvider.searchShows(showTitle)
    // Prefer an exact title match; fall back to the first result.
    const match =
      results.find(
        r => r.show.title?.toLowerCase() === showTitle.toLowerCase(),
      ) ?? results[0]
    if (!match) return
    const route =
      match.show.externalId ?? extractExternalIdFromShowId(match.show.id)
    if (!route) return

    const asEpisodes = await asProvider.getEpisodes(route)
    const slot = asEpisodes[0]
    if (!slot?.airTime) return

    let changed = 0
    for (const ep of episodes) {
      if (ep.airTime) continue
      ep.airTime = slot.airTime
      // Recompute a precise UTC instant from the episode's own date + slot.
      const day = ep.airDate?.slice(0, 10)
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
        try {
          const utc = new Date(`${day}T${slot.airTime}:00Z`)
          if (!Number.isNaN(utc.getTime()))
            ep.airDateTimeUtc = utc.toISOString()
        } catch {
          // keep whatever we had
        }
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
