/**
 * stickyLifecycle tests.
 *
 * Covers the pin decisions behind the Community Highlights lifecycle:
 *   - backfill (already-aired) episodes are never pinned
 *   - the global autoStickyPosts switch disables pinning
 *   - per-show slot and duration overrides are honoured
 *   - the unpin window (`until`) is computed correctly
 *   - isStickyDue marks pin windows that have elapsed
 */

import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {
  DEFAULT_EPISODE_RUNTIME_MINUTES,
  decideEpisodeSticky,
  isStickyDue,
  resolveAirInstantMs,
  STICKY_AIR_BUFFER_MS,
} from './stickyLifecycle.ts'

const AIR = Date.parse('2026-08-24T12:00:00Z')
const MIN = 60_000

/** A live episode that has not finished airing at `now`. */
function liveEpisode(
  overrides: {runtime?: number; airDateTimeUtc?: string} = {},
): {
  airDate: string
  airTime: string
  airDateTimeUtc: string
  runtime?: number
} {
  return {
    airDate: '2026-08-24',
    airTime: '12:00',
    airDateTimeUtc: overrides.airDateTimeUtc ?? '2026-08-24T12:00:00Z',
    runtime: overrides.runtime,
  }
}

describe('resolveAirInstantMs', () => {
  it('prefers airDateTimeUtc', () => {
    assert.equal(resolveAirInstantMs(liveEpisode()), AIR)
  })

  it('falls back to airDate + airTime', () => {
    assert.equal(
      resolveAirInstantMs({
        airDate: '2026-08-24',
        airTime: '12:00',
      } as never),
      Date.parse('2026-08-24T12:00'),
    )
  })

  it('returns null when no air date is known', () => {
    assert.equal(
      resolveAirInstantMs({airDate: '', airTime: undefined} as never),
      null,
    )
  })
})

describe('decideEpisodeSticky', () => {
  it('pins a live/upcoming episode to slot 1 until runtime + buffer', () => {
    const now = AIR - 10 * MIN
    const decision = decideEpisodeSticky({
      episode: liveEpisode({runtime: 42}),
      autoStickyPosts: true,
      now,
    })
    assert.equal(decision.live, true)
    assert.equal(decision.pin, true)
    assert.equal(decision.position, 1)
    assert.equal(decision.untilMs, AIR + 42 * MIN + STICKY_AIR_BUFFER_MS)
  })

  it('uses the default runtime when the episode has none', () => {
    const decision = decideEpisodeSticky({
      episode: liveEpisode(),
      autoStickyPosts: true,
      now: AIR,
    })
    assert.equal(
      decision.untilMs,
      AIR + DEFAULT_EPISODE_RUNTIME_MINUTES * MIN + STICKY_AIR_BUFFER_MS,
    )
  })

  it('never pins a backfill (already-aired) episode', () => {
    // Air time well in the past → its window has fully elapsed.
    const decision = decideEpisodeSticky({
      episode: liveEpisode({runtime: 42}),
      autoStickyPosts: true,
      now: AIR + 3 * 60 * MIN,
    })
    assert.equal(decision.live, false)
    assert.equal(decision.pin, false)
    assert.equal(decision.untilMs, undefined)
  })

  it('does not pin when autoStickyPosts is disabled', () => {
    const decision = decideEpisodeSticky({
      episode: liveEpisode({runtime: 42}),
      autoStickyPosts: false,
      now: AIR - 5 * MIN,
    })
    assert.equal(decision.live, true, 'still live — only pinning is disabled')
    assert.equal(decision.pin, false)
  })

  it('does not pin (and is not live) when the air time is unknown', () => {
    const decision = decideEpisodeSticky({
      episode: {airDate: '', airTime: undefined} as never,
      autoStickyPosts: true,
      now: AIR,
    })
    assert.equal(decision.pin, false)
    assert.equal(decision.live, false)
    assert.equal(decision.untilMs, undefined)
  })

  it('honours a per-show highlight slot override', () => {
    const decision = decideEpisodeSticky({
      episode: liveEpisode({runtime: 42}),
      trackedShow: {stickyPosition: 3},
      autoStickyPosts: true,
      now: AIR - MIN,
    })
    assert.equal(decision.position, 3)
    assert.equal(decision.pin, true)
  })

  it('honours a per-show pin duration override (minutes from air time)', () => {
    const decision = decideEpisodeSticky({
      episode: liveEpisode({runtime: 42}),
      trackedShow: {stickyDurationMinutes: 30},
      autoStickyPosts: true,
      now: AIR - MIN,
    })
    assert.equal(decision.untilMs, AIR + 30 * MIN)
  })

  it('treats stickyDurationMinutes = 0 as "never pin this show"', () => {
    const decision = decideEpisodeSticky({
      episode: liveEpisode({runtime: 42}),
      trackedShow: {stickyDurationMinutes: 0},
      autoStickyPosts: true,
      now: AIR - MIN,
    })
    assert.equal(decision.pin, false)
  })
})

describe('isStickyDue', () => {
  const now = Date.parse('2026-08-24T12:00:00Z')

  it('is due once the until instant has passed', () => {
    assert.equal(isStickyDue('2026-08-24T11:59:00Z', now), true)
  })

  it('is not due while the until instant is in the future', () => {
    assert.equal(isStickyDue('2026-08-24T12:01:00Z', now), false)
  })

  it('is due when until is missing or unreadable (clean up the entry)', () => {
    assert.equal(isStickyDue(undefined, now), true)
    assert.equal(isStickyDue(null, now), true)
    assert.equal(isStickyDue('not-a-date', now), true)
  })
})
