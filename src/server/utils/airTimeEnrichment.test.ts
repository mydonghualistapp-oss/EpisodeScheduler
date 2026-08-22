/**
 * Unit tests for applyWeeklySlotToEpisodes and the underlying
 * zonedTimeToUtcIso calculation.
 *
 * The critical contract being tested:
 *   SIMKL episode DATE (day-level) + AnimeSchedule weeklyAirSlot
 *   (weekday/time/timezone) → correct UTC airDateTimeUtc
 *
 * Edge cases covered:
 *   - Normal weekly anime (Asia/Tokyo, UTC+9)
 *   - Donghua (Asia/Shanghai, UTC+8)
 *   - Episodes crossing UTC midnight (e.g. 23:00 JST = 14:00 UTC)
 *   - DST-sensitive timezone (America/New_York)
 *   - Missing weeklyAirSlot → no enrichment
 *   - Episodes already having airTime → skipped
 *   - Missing airDate → skipped
 */
import assert from 'node:assert/strict'
import {describe, it} from 'node:test'

import type {Episode} from '../../shared/models/Episode.ts'
import {applyWeeklySlotToEpisodes, AIR_TIME_ENRICHMENT_VERSION} from './airTimeEnrichment.ts'

function makeEpisode(overrides: Partial<Episode> & {episodeNumber: number}): Episode {
  return {
    id: `test-ep-${overrides.episodeNumber}`,
    showId: 'test-show',
    externalId: `test-${overrides.episodeNumber}`,
    seasonNumber: 1,
    title: `Episode ${overrides.episodeNumber}`,
    airDate: '',
    isAired: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

describe('applyWeeklySlotToEpisodes', () => {
  it('should compute correct UTC time for Asia/Tokyo (UTC+9)', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 6, // Sunday
        time: '10:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    // SIMKL says this episode airs on Sunday Aug 24, 2026 (day-level only)
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-24T00:00:00+09:00'}),
    ]

    const changed = applyWeeklySlotToEpisodes(show, episodes)
    assert.ok(changed, 'should return true when episodes are enriched')

    // 10:00 JST = 01:00 UTC
    assert.equal(episodes[0]!.airTime, '10:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-24T01:00:00.000Z')
    assert.equal(episodes[0]!.airTimeVersion, AIR_TIME_ENRICHMENT_VERSION)
  })

  it('should compute correct UTC time for Asia/Shanghai (UTC+8)', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 5, // Saturday
        time: '21:00',
        timezone: 'Asia/Shanghai',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    // SIMKL says this episode airs on Saturday Aug 22
    const episodes = [
      makeEpisode({episodeNumber: 150, airDate: '2026-08-22T00:00:00+08:00'}),
    ]

    applyWeeklySlotToEpisodes(show, episodes)

    // 21:00 CST = 13:00 UTC
    assert.equal(episodes[0]!.airTime, '21:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-22T13:00:00.000Z')
  })

  it('should handle episodes crossing UTC midnight (23:00 JST = 14:00 UTC same day)', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 6, // Sunday
        time: '23:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-24T00:00:00+09:00'}),
    ]

    applyWeeklySlotToEpisodes(show, episodes)

    // 23:00 JST on Aug 24 = 14:00 UTC on Aug 24 (no midnight crossing)
    assert.equal(episodes[0]!.airTime, '23:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-24T14:00:00.000Z')
  })

  it('should handle late-night donghua (00:30 Asia/Shanghai = previous day 16:30 UTC)', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 0, // Sunday
        time: '00:30',
        timezone: 'Asia/Shanghai',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    // SIMKL date is Sunday (the calendar date when the show "airs" in China time)
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-24T00:00:00+08:00'}),
    ]

    applyWeeklySlotToEpisodes(show, episodes)

    // 00:30 CST on Aug 24 = 16:30 UTC on Aug 23
    assert.equal(episodes[0]!.airTime, '00:30')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-23T16:30:00.000Z')
  })

  it('should handle America/New_York with DST (EDT = UTC-4)', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 3, // Wednesday
        time: '21:00',
        timezone: 'America/New_York',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    // August is EDT (UTC-4)
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-26T00:00:00-04:00'}),
    ]

    applyWeeklySlotToEpisodes(show, episodes)

    // 21:00 EDT on Aug 26 = 01:00 UTC on Aug 27
    assert.equal(episodes[0]!.airTime, '21:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-27T01:00:00.000Z')
  })

  it('should handle America/New_York in winter (EST = UTC-5)', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 2, // Tuesday
        time: '20:00',
        timezone: 'America/New_York',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    // January is EST (UTC-5)
    const episodes = [
      makeEpisode({episodeNumber: 5, airDate: '2026-01-13T00:00:00-05:00'}),
    ]

    applyWeeklySlotToEpisodes(show, episodes)

    // 20:00 EST on Jan 13 = 01:00 UTC on Jan 14
    assert.equal(episodes[0]!.airTime, '20:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-01-14T01:00:00.000Z')
  })

  it('should return false when weeklyAirSlot is null', () => {
    const show = {weeklyAirSlot: null}
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-24T00:00:00+09:00'}),
    ]

    const changed = applyWeeklySlotToEpisodes(show, episodes)
    assert.equal(changed, false)
    assert.equal(episodes[0]!.airTime, undefined)
    assert.equal(episodes[0]!.airDateTimeUtc, undefined)
  })

  it('should return false when weeklyAirSlot is undefined', () => {
    const show = {} as {weeklyAirSlot: undefined}
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-24T00:00:00+09:00'}),
    ]

    const changed = applyWeeklySlotToEpisodes(show, episodes)
    assert.equal(changed, false)
  })

  it('should skip episodes that already have airTime', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 6,
        time: '10:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    const episodes = [
      makeEpisode({
        episodeNumber: 1,
        airDate: '2026-08-24T00:00:00+09:00',
        airTime: '14:00', // already enriched
        airDateTimeUtc: '2026-08-24T05:00:00.000Z',
      }),
    ]

    const changed = applyWeeklySlotToEpisodes(show, episodes)
    assert.equal(changed, false)
    // Existing values preserved
    assert.equal(episodes[0]!.airTime, '14:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-24T05:00:00.000Z')
  })

  it('should skip episodes with no airDate', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 6,
        time: '10:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: ''}),
    ]

    const changed = applyWeeklySlotToEpisodes(show, episodes)
    assert.equal(changed, false)
    assert.equal(episodes[0]!.airTime, undefined)
  })

  it('should enrich multiple episodes at once', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 5, // Saturday
        time: '18:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
    }
    const episodes = [
      makeEpisode({episodeNumber: 1, airDate: '2026-08-15T00:00:00+09:00'}),
      makeEpisode({episodeNumber: 2, airDate: '2026-08-22T00:00:00+09:00'}),
      makeEpisode({episodeNumber: 3, airDate: '2026-08-29T00:00:00+09:00'}),
      // One episode already enriched — should be skipped
      makeEpisode({
        episodeNumber: 4,
        airDate: '2026-09-05T00:00:00+09:00',
        airTime: '09:00',
        airDateTimeUtc: '2026-09-05T00:00:00.000Z',
      }),
    ]

    const changed = applyWeeklySlotToEpisodes(show, episodes)
    assert.ok(changed)

    // 18:00 JST = 09:00 UTC
    assert.equal(episodes[0]!.airTime, '18:00')
    assert.equal(episodes[0]!.airDateTimeUtc, '2026-08-15T09:00:00.000Z')

    assert.equal(episodes[1]!.airTime, '18:00')
    assert.equal(episodes[1]!.airDateTimeUtc, '2026-08-22T09:00:00.000Z')

    assert.equal(episodes[2]!.airTime, '18:00')
    assert.equal(episodes[2]!.airDateTimeUtc, '2026-08-29T09:00:00.000Z')

    // Episode 4 preserved its existing values
    assert.equal(episodes[3]!.airTime, '09:00')
    assert.equal(episodes[3]!.airDateTimeUtc, '2026-09-05T00:00:00.000Z')
  })

  it('should return false for empty episode list', () => {
    const show = {
      weeklyAirSlot: {
        weekday: 6,
        time: '10:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
    }

    const changed = applyWeeklySlotToEpisodes(show, [])
    assert.equal(changed, false)
  })
})
