/** Cross-provider air-time enrichment, shared by SyncWorker and EpisodeWorker.
 *
 * **v2 — weeklyAirSlot cache** (replaces the old per-episode search model):
 *
 * SIMKL stores many donghua dates as midnight placeholders with no real air
 * time.  AnimeSchedule's timetable encodes the show's *recurring* weekly
 * broadcast slot (same weekday, same time-of-day, every week in a season).
 * That slot is fetched ONCE and stored as `show.weeklyAirSlot`, then applied
 * to every episode that lacks a time — no more per-episode AnimeSchedule
 * calls.
 *
 * The slot is re-validated:
 *   - When `lastValidatedAt` is older than the Auto Sync interval setting.
 *   - Immediately if the show is currently delayed (delayedUntil in the
 *     future) — a stale cached slot during a delay would be confidently
 *     wrong.
 *
 * SIMKL remains authoritative for: episode calendar DATEs (day-level), and
 * `raw.aired` (isAired).  AnimeSchedule is ONLY used for time-of-day,
 * cached via `weeklyAirSlot`.
 *
 * Never throws — a failure simply leaves the episodes as the source provider
 * returned them.  Callers persist `trackedShow` and the show record.
 */

import type {Episode} from '../../shared/models/Episode.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import type {AnimeScheduleProvider} from '../providers/animeschedule/AnimeScheduleProvider.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {
  ENRICHMENT_TYPE,
  type EnrichmentStorage,
  runOrWait,
} from '../services/enrichment/EnrichmentGuard.ts'
import {extractExternalIdFromShowId} from './showUtils.ts'

/** Bump when the enrichment's instant computation changes. Stored episodes
 * with an older (or missing) airTimeVersion are re-enriched on the next sync
 * instead of carrying forward their stale air time. */
export const AIR_TIME_ENRICHMENT_VERSION = 2 // bumped for weeklyAirSlot refactor

/** Bump when the timezone derivation logic in findWeeklySlot changes
 * (e.g. when we started using the timetable's donghua flag instead of
 * blindly using the show's stored timezone).  Slots with an older
 * tzVersion are force-re-validated on the next tick. */
const SLOT_TZ_VERSION = 2 // v2: donghua flag-based timezone (was v1 with wrong Asia/Tokyo for donghua)

/**
 * Apply the show's cached `weeklyAirSlot` to every episode that lacks an
 * air time.  No API calls — pure computation from the cached slot + each
 * episode's SIMKL-provided calendar date.
 *
 * SIMKL's `raw.date` carries a calendar DATE (day-level) that is correct for
 * each episode — even donghua placeholders have the right *day*, just a fake
 * midnight time.  We take that date portion and combine it with the cached
 * weekly slot's time-of-day and timezone to produce the real airDateTimeUtc.
 *
 * @returns true if any episode was enriched (caller should persist)
 */
export function applyWeeklySlotToEpisodes(
  show: {
    weeklyAirSlot?: {
      weekday: number
      time: string
      timezone: string
      lastValidatedAt: string
    } | null
  },
  episodes: Episode[],
): boolean {
  const slot = show.weeklyAirSlot
  if (!slot) {
    console.log(
      `[WeeklySlot] applyWeeklySlotToEpisodes: no slot available — skipping ${episodes.length} episodes`,
    )
    return false
  }

  let changed = 0
  let skipped = 0
  for (const ep of episodes) {
    if (ep.airTime) {
      skipped++
      continue
    }

    // Extract the date portion from SIMKL's raw.date (YYYY-MM-DDT...)
    const dateStr = ep.airDate?.slice(0, 10)
    if (!dateStr) {
      console.log(
        `[WeeklySlot] applyWeeklySlotToEpisodes: no date for S${ep.seasonNumber}E${ep.episodeNumber} (airDate=${ep.airDate ?? 'null'})`,
      )
      continue
    }

    const airDateTimeUtc = zonedTimeToUtcIso(dateStr, slot.time, slot.timezone)
    if (!airDateTimeUtc) {
      console.log(
        `[WeeklySlot] applyWeeklySlotToEpisodes: zonedTimeToUtcIso failed for date=${dateStr} time=${slot.time} tz=${slot.timezone}`,
      )
      continue
    }

    ep.airTime = slot.time
    ep.airDateTimeUtc = airDateTimeUtc
    ep.airTimeVersion = AIR_TIME_ENRICHMENT_VERSION
    changed++
  }

  console.log(
    `[WeeklySlot] applyWeeklySlotToEpisodes: slot=${slot.time}/${slot.timezone} changed=${changed} skipped=${skipped} total=${episodes.length}`,
  )
  return changed > 0
}

/**
 * Re-validate (or first-populate) the show's `weeklyAirSlot` from
 * AnimeSchedule.  Called by SyncWorker/EpisodeWorker during sync.
 *
 * Skips the API call if the slot is already fresh AND the show isn't
 * delayed — this is the key performance win versus the old per-episode
 * enrichment.
 *
 * @param autoSyncIntervalMs  The app's Auto Sync interval in milliseconds
 *   (from GeneralSettings.autoSyncIntervalHours * 3600_000).  The slot is
 *   re-validated when `lastValidatedAt` is older than this.
 * @returns true if the show record was modified (caller should persist)
 */
async function _doRefreshWeeklyAirSlot(
  trackedShow: TrackedShow,
  autoSyncIntervalMs: number,
): Promise<boolean> {
  const show = trackedShow.show
  if (show.source !== 'SIMKL') {
    console.log(
      `[WeeklySlot] Skip "${show.title}" — source=${show.source}, not SIMKL`,
    )
    return false // only SIMKL shows use AnimeSchedule enrichment
  }

  const route = show.externalId ?? extractExternalIdFromShowId(show.id)
  if (!route) {
    console.log(
      `[WeeklySlot] Skip "${show.title}" — no externalId found (show.id=${show.id})`,
    )
    return false
  }

  const asProviderRaw = providerRegistry.getProvider('AnimeSchedule')
  if (!asProviderRaw) {
    console.log(
      `[WeeklySlot] Skip "${show.title}" — AnimeSchedule provider not registered`,
    )
    return false
  }
  const asProvider = asProviderRaw as AnimeScheduleProvider

  // Determine whether we need to re-validate.
  const slot = show.weeklyAirSlot
  const now = Date.now()
  const lastValidated = slot?.lastValidatedAt
    ? new Date(slot.lastValidatedAt).getTime()
    : 0
  const intervalElapsed = now - lastValidated > autoSyncIntervalMs

  // If we already have a slot and the interval hasn't elapsed, skip.
  // Exception: force re-validation on first track (no slot yet) or when
  // the slot's tzVersion is stale (timezone logic changed).
  const tzVersion = (slot as any)?.tzVersion as number | undefined
  const tzStale = slot && tzVersion !== SLOT_TZ_VERSION
  if (slot && !intervalElapsed && !tzStale) {
    console.log(
      `[WeeklySlot] Skip "${show.title}" — slot exists (weekday=${slot.weekday} time=${slot.time} tz=${slot.timezone}), ` +
        `interval not elapsed (lastValidated=${slot.lastValidatedAt}, intervalMs=${autoSyncIntervalMs})`,
    )
    return false
  }
  if (tzStale) {
    console.log(
      `[WeeklySlot] Force re-validation for "${show.title}" — slot tzVersion=${tzVersion ?? 'missing'} < required ${SLOT_TZ_VERSION}`,
    )
  }
  console.log(
    `[WeeklySlot] Will fetch for "${show.title}" — route=${route} slot=${slot ? 'exists' : 'null'} intervalElapsed=${intervalElapsed}`,
  )

  try {
    // If the show doesn't have a MAL ID yet (first track from SIMKL),
    // look it up on AnimeSchedule to enable exact timetable matching.
    const malId = show.malId
    if (!malId && show.title) {
      try {
        const resolvedRoute = await asProvider.lookupMalRoute(show.title)
        if (resolvedRoute) {
          console.log(
            `[WeeklySlot] Resolved MAL route for "${show.title}" → "${resolvedRoute}"`,
          )
        }
      } catch {
        /* non-fatal — fall back to fuzzy title match */
      }
    }
    const result = await asProvider.findWeeklySlot(
      route,
      show.timezone,
      show.title,
      malId,
    )
    if (!result) {
      // No timetable entry found — show not airing this week.  Only set to
      // null if we never had a slot (first track).  Preserve an existing slot
      // if the interval simply elapsed but the show is temporarily absent.
      if (!slot) {
        show.weeklyAirSlot = null
        show.updatedAt = new Date()
        console.log(
          `[WeeklySlot] No timetable entry for "${show.title}" — weeklyAirSlot set to null`,
        )
      }
      return false
    }

    const {
      weekday,
      time,
      timezone,
      isDelayed,
      delayedUntil,
      episodeOverride,
      subtractedEpisodeNumber,
    } = result

    // Build the new slot
    const newSlot = {
      weekday,
      time,
      timezone,
      tzVersion: SLOT_TZ_VERSION,
      lastValidatedAt: new Date().toISOString(),
    }

    // Check if the slot actually changed
    const slotChanged =
      !slot ||
      slot.weekday !== weekday ||
      slot.time !== time ||
      slot.timezone !== timezone

    if (isDelayed) {
      console.log(
        `[WeeklySlot] Forced re-check for "${show.title}" — show is delayed` +
          (delayedUntil ? ` until ${delayedUntil}` : ''),
      )
    }

    // Store episodeOverride on the show record if present
    if (episodeOverride) {
      show.episodeOverride = episodeOverride
      if (episodeOverride.overrideDate && episodeOverride.overrideEpisode) {
        const extraEps = (episodeOverride.episodesAired ?? 0) + 1
        console.log(
          `[WeeklySlot] Episode override for "${show.title}": ` +
            `${extraEps} episode(s) aired on ${episodeOverride.overrideDate} ` +
            `(up to E${episodeOverride.overrideEpisode})`,
        )
      }
    }

    if (slotChanged) {
      show.weeklyAirSlot = newSlot
      show.updatedAt = new Date()
      // Backfill timezone from AnimeSchedule match if still unknown
      if (!show.timezone && timezone) {
        show.timezone = timezone
      }
      console.log(
        `[WeeklySlot] Set for "${show.title}": weekday=${weekday} time=${time} tz=${timezone}` +
          (isDelayed
            ? ` [delayed${delayedUntil ? ` until ${delayedUntil}` : ''}]`
            : '') +
          (subtractedEpisodeNumber
            ? ` [batch drop from E${subtractedEpisodeNumber}]`
            : ''),
      )
      return true
    }

    // Slot unchanged — just update lastValidatedAt
    if (slot) {
      slot.lastValidatedAt = newSlot.lastValidatedAt
      show.updatedAt = new Date()
    }
    return true
  } catch (err) {
    console.warn(
      `[WeeklySlot] Refresh failed for "${show.title}": ` +
        (err instanceof Error ? err.message : String(err)),
    )
    return false
  }
}

export async function refreshWeeklyAirSlotIfNeeded(
  trackedShow: TrackedShow,
  autoSyncIntervalMs: number,
  storage?: EnrichmentStorage,
): Promise<boolean> {
  return runOrWait(
    trackedShow,
    () => _doRefreshWeeklyAirSlot(trackedShow, autoSyncIntervalMs),
    {type: ENRICHMENT_TYPE.WEEKLY_SLOT, storage},
  )
}

// ── Helpers ─────────────────────────────────────────────────

/**
 * Convert a "YYYY-MM-DD" date + "HH:MM" time in a given IANA timezone
 * to a UTC ISO string.
 *
 * Uses `Intl.DateTimeFormat` to resolve the UTC offset at the given wall
 * clock instant, then subtracts it from the wall clock expressed as UTC
 * milliseconds — no external deps.
 *
 * Returns undefined if the inputs are invalid.
 */
function zonedTimeToUtcIso(
  dateStr: string, // "YYYY-MM-DD"
  timeStr: string, // "HH:MM"
  timeZone: string,
): string | undefined {
  try {
    const parts = dateStr.split('-').map(Number)
    const timeParts = timeStr.split(':').map(Number)
    const year = parts[0] ?? 0
    const month = (parts[1] ?? 1) - 1
    const day = parts[2] ?? 1
    const hour = timeParts[0] ?? 0
    const minute = timeParts[1] ?? 0
    if ([year, month, day, hour, minute].some(v => Number.isNaN(v)))
      return undefined

    // Express the wall clock as UTC milliseconds.  This is NOT the final
    // answer — it's the anchor point from which we measure the timezone offset.
    const wallClockAsUtcMs = Date.UTC(year, month, day, hour, minute)

    // Get the UTC offset (in ms) of the target timezone at this instant.
    // Intl.DateTimeFormat gives us the wall-clock parts in the target zone;
    // we reconstruct the UTC ms and subtract.
    const offsetMs = getTimezoneOffsetMs(wallClockAsUtcMs, timeZone)

    const result = new Date(wallClockAsUtcMs - offsetMs)
    return result.toISOString()
  } catch {
    return undefined
  }
}

/**
 * Get the UTC offset (in milliseconds) of an IANA timezone at a given
 * instant.  Positive = timezone is ahead of UTC (e.g. Asia/Tokyo = +9h).
 *
 * Uses `Intl.DateTimeFormat` to extract the wall-clock representation of
 * `utcMs` in the target timezone, then recomputes the UTC ms of that wall
 * clock.  The difference is the offset.
 */
function getTimezoneOffsetMs(utcMs: number, timeZone: string): number {
  const dt = new Date(utcMs)
  // Format in the target timezone to get decomposed parts
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hour12: false,
  }).formatToParts(dt)

  const get = (type: string): number => {
    const val = parts.find(p => p.type === type)
    return val ? parseInt(val.value, 10) : 0
  }

  // Reconstruct the wall-clock as UTC ms
  const tzWallMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') === 24 ? 0 : get('hour'), // hour12:false can return 24 for midnight
    get('minute'),
    get('second'),
  )

  return tzWallMs - utcMs
}
