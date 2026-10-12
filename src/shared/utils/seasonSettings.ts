/**
 * Utility to resolve per-season settings from a TrackedShow's
 * trackedSeasons map, falling back to root-level defaults.
 */

import type {TrackedShow} from '../models/TrackedShow.ts'

export interface SeasonSettings {
  season: number
  titleSeason?: number
  postLeadTimeMinutes: number
  titleTemplate: string
  flairTemplateId?: string
  flairText?: string
  backfillAiredEpisodes: boolean
  spoilerSynopsis: boolean
  isActive: boolean
  isComplete: boolean
}

/** Resolve settings for a specific season, using trackedSeasons map first,
 *  then falling back to root-level TrackedShow fields. */
export function resolveSeasonSettings(
  tracked: TrackedShow,
  seasonNumber: number,
): SeasonSettings {
  const seasonKey = String(seasonNumber)
  const seasonConfig = tracked.trackedSeasons?.[seasonKey]

  return {
    season: seasonNumber,
    titleSeason: seasonConfig?.titleSeason ?? tracked.titleSeason,
    postLeadTimeMinutes:
      seasonConfig?.postLeadTimeMinutes ?? tracked.postLeadTimeMinutes,
    titleTemplate: seasonConfig?.titleTemplate ?? tracked.titleTemplate ?? '',
    flairTemplateId: seasonConfig?.flairTemplateId ?? tracked.flairTemplateId,
    flairText: seasonConfig?.flairText ?? tracked.flairText,
    backfillAiredEpisodes:
      seasonConfig?.backfillAiredEpisodes ??
      tracked.backfillAiredEpisodes ??
      false,
    spoilerSynopsis:
      seasonConfig?.spoilerSynopsis ?? tracked.spoilerSynopsis ?? false,
    isActive: seasonConfig?.isActive ?? tracked.isActive,
    isComplete: seasonConfig?.isComplete ?? tracked.isComplete ?? false,
  }
}

/** Check if a specific season is being tracked. */
export function isSeasonTracked(
  tracked: TrackedShow,
  seasonNumber: number,
): boolean {
  // Root-level season always tracked
  if (tracked.season === seasonNumber) return true
  // Check trackedSeasons map
  const seasonKey = String(seasonNumber)
  const seasonConfig = tracked.trackedSeasons?.[seasonKey]
  return seasonConfig?.isActive !== false && !!seasonConfig
}

/** Get all season numbers being tracked for a show. */
export function getTrackedSeasonNumbers(tracked: TrackedShow): number[] {
  const seasons = new Set<number>([tracked.season])
  if (tracked.trackedSeasons) {
    for (const [key, config] of Object.entries(tracked.trackedSeasons)) {
      if (config.isActive !== false) {
        seasons.add(Number(key))
      }
    }
  }
  return [...seasons].sort((a, b) => a - b)
}
