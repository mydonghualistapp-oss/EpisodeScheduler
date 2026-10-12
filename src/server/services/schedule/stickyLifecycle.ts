/**
 * Pure helpers for the Community Highlights (sticky) lifecycle.
 *
 * Kept free of I/O so the pinning decisions can be unit-tested directly:
 *   - which freshly created episode threads get pinned, in which slot, and
 *     until when (honouring per-show overrides and the global on/off switch)
 *   - when a pinned thread's window has elapsed and it should be unpinned
 */

import type {Episode} from '../../../shared/models/Episode.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'

/** Community Highlight slot (1 = top). Maps to the display order that
 *  `Subreddit.reorderHighlightedPosts()` maintains. */
export type HighlightSlot = 1 | 2 | 3 | 4

/** Default episode runtime (minutes) when the provider supplies none, used to
 *  decide how long a thread stays pinned. */
export const DEFAULT_EPISODE_RUNTIME_MINUTES = 60

/** Extra grace period added after an episode's runtime before its thread is
 *  unpinned, absorbing air-time / schedule variance. */
export const STICKY_AIR_BUFFER_MS = 15 * 60_000

/** The slot live episode threads are pinned to by default (1 = top spot). */
export const DEFAULT_EPISODE_STICKY_POSITION: HighlightSlot = 1

/** Episode fields needed to resolve the pin window. */
export type StickyEpisode = Pick<
  Episode,
  'airDate' | 'airTime' | 'airDateTimeUtc' | 'runtime'
>

/** Per-show sticky overrides. */
export type StickyShowConfig = Pick<
  TrackedShow,
  'stickyPosition' | 'stickyDurationMinutes'
>

export interface StickyDecision {
  /** Episode is inside its live window (air time → unpin time). */
  live: boolean
  /** Whether the thread should be pinned: live, pinning enabled globally, and
   *  not opted out for this show (`stickyDurationMinutes === 0`). */
  pin: boolean
  /** Community Highlight slot to pin to. */
  position: HighlightSlot
  /** Instant the thread should be unpinned, when known. */
  untilMs?: number
}

/** Resolve an episode's air instant (UTC ms), or null when unknown. */
export function resolveAirInstantMs(
  episode: Pick<StickyEpisode, 'airDate' | 'airTime' | 'airDateTimeUtc'>,
): number | null {
  if (episode.airDateTimeUtc) {
    const ms = new Date(episode.airDateTimeUtc).getTime()
    if (!Number.isNaN(ms)) return ms
  }
  if (episode.airDate) {
    const iso = episode.airTime
      ? `${episode.airDate}T${episode.airTime}`
      : episode.airDate
    const ms = new Date(iso).getTime()
    if (!Number.isNaN(ms)) return ms
  }
  return null
}

/** Compute the instant a thread should be unpinned for an episode. */
export function resolveStickyUntilMs(
  episode: StickyEpisode,
  trackedShow?: StickyShowConfig,
): number | undefined {
  const airMs = resolveAirInstantMs(episode)
  if (airMs === null) return undefined
  const override = trackedShow?.stickyDurationMinutes
  if (override != null) return airMs + override * 60_000
  const runtimeMinutes =
    episode.runtime && episode.runtime > 0
      ? episode.runtime
      : DEFAULT_EPISODE_RUNTIME_MINUTES
  return airMs + runtimeMinutes * 60_000 + STICKY_AIR_BUFFER_MS
}

/**
 * Decide whether a freshly created episode thread should be pinned, and until
 * when. Backfill (already-aired) episodes land past their `until`, so `live`
 * and `pin` are both false — they are never pinned.
 */
export function decideEpisodeSticky(opts: {
  episode: StickyEpisode
  trackedShow?: StickyShowConfig
  /** Global `autoStickyPosts` setting (true = pinning enabled). */
  autoStickyPosts: boolean
  /** Injectable clock for tests. */
  now?: number
}): StickyDecision {
  const position =
    opts.trackedShow?.stickyPosition ?? DEFAULT_EPISODE_STICKY_POSITION
  const untilMs = resolveStickyUntilMs(opts.episode, opts.trackedShow)
  const now = opts.now ?? Date.now()
  const live = untilMs != null && now < untilMs
  const optedOut = opts.trackedShow?.stickyDurationMinutes === 0
  return {
    live,
    pin: live && opts.autoStickyPosts && !optedOut,
    position,
    untilMs: live ? untilMs : undefined,
  }
}

/** True when a pinned thread's stored `until` has passed (or is unreadable),
 *  meaning it should now be unpinned. */
export function isStickyDue(
  untilIso: string | undefined | null,
  now: number = Date.now(),
): boolean {
  if (!untilIso) return true
  const ms = new Date(untilIso).getTime()
  if (Number.isNaN(ms)) return true
  return ms <= now
}
