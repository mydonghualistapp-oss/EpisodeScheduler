/**
 * Discovery cadence — how often the app may spend one provider call checking a
 * tracked show for newly added episodes.
 *
 * This is deliberately independent of the calendar cache TTL. The calendar
 * stays the primary scheduling source (and its cache still serves every normal
 * calendar request), but episode discovery is no longer blocked while
 * `calendar:{showId}` is fresh: the cadence below decides when the provider is
 * asked again, and the resolver's tier-2 fingerprint check performs exactly one
 * provider call per due check.
 *
 * Modes:
 *   air      — an episode is airing now, or aired/will air inside
 *              DISCOVERY_URGENT_WINDOW_HOURS: check every fast interval.
 *   upcoming — the next air instant is inside DISCOVERY_UPCOMING_HORIZON_HOURS:
 *              check every standard interval.
 *   idle     — nothing scheduled soon: fall back to the calendar TTL so dormant
 *              shows are not polled.
 *   complete — finished season: a cheap reopen check on a long cadence.
 */

import {
  DISCOVERY_COMPLETE_RECHECK_HOURS,
  DISCOVERY_PROBE_FAST_MINUTES,
  DISCOVERY_PROBE_IDLE_MINUTES,
  DISCOVERY_PROBE_STANDARD_MINUTES,
  DISCOVERY_UPCOMING_HORIZON_HOURS,
  DISCOVERY_URGENT_WINDOW_HOURS,
} from '../../../shared/constants/index.ts'
import type {ResolvedCalendar} from '../calendar/types.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000

export type DiscoveryCadenceMode = 'air' | 'upcoming' | 'idle' | 'complete'

export interface DiscoveryCadence {
  /** Why this interval was chosen — surfaced in logs. */
  mode: DiscoveryCadenceMode

  /** Minimum time that must pass between provider checks for this show. */
  intervalMs: number

  /** Earliest unaired air instant known at decision time, if any. */
  nextAirInstantUtc: string | null

  /** Last known provider contact for this show, if any. */
  lastCheckAt: number | null

  /** Age of the last provider contact, if any. */
  lastCheckAgeMs: number | null

  /** True when a provider check is allowed now. */
  due: boolean
}

/**
 * Earliest unaired air instant in the calendar, preferring the tracked season.
 * Falls back to every season when the tracked season has no entries (providers
 * that number sequel shows as a standalone season).
 */
export function nextAirInstantFromCalendar(
  calendar: ResolvedCalendar | null,
  season?: number,
): string | null {
  if (!calendar || calendar.entries.length === 0) return null

  const seasonEntries =
    season != null
      ? calendar.entries.filter(entry => entry.seasonNumber === season)
      : []
  const candidates = (
    seasonEntries.length > 0 ? seasonEntries : calendar.entries
  ).filter(entry => !entry.isAired && entry.airDateTimeUtc)

  let earliest: string | null = null
  let earliestMs = Number.POSITIVE_INFINITY
  for (const entry of candidates) {
    const instant = entry.airDateTimeUtc
    if (!instant) continue
    const ms = Date.parse(instant)
    if (!Number.isFinite(ms) || ms >= earliestMs) continue
    earliestMs = ms
    earliest = instant
  }
  return earliest
}

/** Decide the discovery interval for a show and whether a check is due now. */
export function resolveDiscoveryCadence(input: {
  now: number
  isComplete: boolean
  nextAirInstantUtc: string | null
  lastCheckAt: number | null
}): DiscoveryCadence {
  const {now, isComplete, nextAirInstantUtc, lastCheckAt} = input

  const airMs = nextAirInstantUtc ? Date.parse(nextAirInstantUtc) : Number.NaN
  const knownAirInstant = Number.isFinite(airMs)
  const hoursUntilAir = knownAirInstant
    ? (airMs - now) / HOUR_MS
    : Number.POSITIVE_INFINITY

  let mode: DiscoveryCadenceMode
  let intervalMs: number
  if (isComplete) {
    mode = 'complete'
    intervalMs = DISCOVERY_COMPLETE_RECHECK_HOURS * HOUR_MS
  } else if (
    knownAirInstant &&
    Math.abs(hoursUntilAir) <= DISCOVERY_URGENT_WINDOW_HOURS
  ) {
    mode = 'air'
    intervalMs = DISCOVERY_PROBE_FAST_MINUTES * MINUTE_MS
  } else if (
    knownAirInstant &&
    hoursUntilAir <= DISCOVERY_UPCOMING_HORIZON_HOURS
  ) {
    mode = 'upcoming'
    intervalMs = DISCOVERY_PROBE_STANDARD_MINUTES * MINUTE_MS
  } else {
    mode = 'idle'
    intervalMs = DISCOVERY_PROBE_IDLE_MINUTES * MINUTE_MS
  }

  const lastCheckAgeMs =
    lastCheckAt == null ? null : Math.max(0, now - lastCheckAt)
  const due = lastCheckAgeMs == null || lastCheckAgeMs >= intervalMs

  return {
    mode,
    intervalMs,
    nextAirInstantUtc: knownAirInstant ? nextAirInstantUtc : null,
    lastCheckAt: lastCheckAt ?? null,
    lastCheckAgeMs,
    due,
  }
}
