import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {
  DISCOVERY_COMPLETE_RECHECK_HOURS,
  DISCOVERY_PROBE_FAST_MINUTES,
  DISCOVERY_PROBE_IDLE_MINUTES,
  DISCOVERY_PROBE_STANDARD_MINUTES,
} from '../../../shared/constants/index.ts'
import type {ResolvedCalendar} from '../calendar/types.ts'
import {
  nextAirInstantFromCalendar,
  resolveDiscoveryCadence,
} from './DiscoveryCadence.ts'

const MINUTE = 60_000
const HOUR = 3_600_000
const NOW = Date.parse('2026-11-30T12:00:00.000Z')

function calendarWith(
  entries: Array<{
    season: number
    episode: number
    air: string | null
    aired: boolean
  }>,
): ResolvedCalendar {
  return {
    showId: 'tvmaze-74571',
    entries: entries.map(entry => ({
      seasonNumber: entry.season,
      episodeNumber: entry.episode,
      title: `Episode ${entry.episode}`,
      externalId: `ep-${entry.season}-${entry.episode}`,
      airDate: (entry.air ?? '').slice(0, 10),
      airDateTimeUtc: entry.air ?? undefined,
      isAired: entry.aired,
      dateSource: 'TVMaze',
      timeSource: 'TVMaze(airstamp)',
      resolutionConfidence: 'high' as const,
    })),
    resolutionStatus: 'complete',
    dateSource: {},
    timeSource: {},
    resolvedAt: new Date(NOW).toISOString(),
    providersConsulted: ['TVMaze'],
    warnings: [],
    providerFingerprint: 'fp',
  }
}

describe('resolveDiscoveryCadence', () => {
  it('checks every fast interval while an episode is airing', () => {
    const cadence = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: new Date(NOW + 1 * HOUR).toISOString(),
      lastCheckAt: null,
    })
    assert.equal(cadence.mode, 'air')
    assert.equal(cadence.intervalMs, DISCOVERY_PROBE_FAST_MINUTES * MINUTE)
    assert.equal(cadence.due, true)
  })

  it('keeps the fast interval shortly after an air instant', () => {
    const cadence = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: new Date(NOW - 2 * HOUR).toISOString(),
      lastCheckAt: null,
    })
    assert.equal(cadence.mode, 'air')
    assert.equal(cadence.intervalMs, DISCOVERY_PROBE_FAST_MINUTES * MINUTE)
  })

  it('uses the standard interval for an episode a day away', () => {
    const cadence = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: new Date(NOW + 24 * HOUR).toISOString(),
      lastCheckAt: null,
    })
    assert.equal(cadence.mode, 'upcoming')
    assert.equal(cadence.intervalMs, DISCOVERY_PROBE_STANDARD_MINUTES * MINUTE)
  })

  it('falls back to the calendar TTL when nothing is scheduled soon', () => {
    const cadence = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: new Date(NOW + 30 * 24 * HOUR).toISOString(),
      lastCheckAt: null,
    })
    assert.equal(cadence.mode, 'idle')
    assert.equal(cadence.intervalMs, DISCOVERY_PROBE_IDLE_MINUTES * MINUTE)
  })

  it('treats a show with no known air instant as idle', () => {
    const cadence = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: null,
      lastCheckAt: null,
    })
    assert.equal(cadence.mode, 'idle')
    assert.equal(cadence.nextAirInstantUtc, null)
  })

  it('rechecks completed shows once a day', () => {
    const cadence = resolveDiscoveryCadence({
      now: NOW,
      isComplete: true,
      nextAirInstantUtc: null,
      lastCheckAt: null,
    })
    assert.equal(cadence.mode, 'complete')
    assert.equal(cadence.intervalMs, DISCOVERY_COMPLETE_RECHECK_HOURS * HOUR)
  })

  it('is not due while a recent check is inside the interval', () => {
    const airInstant = new Date(NOW + 1 * HOUR).toISOString()
    const justChecked = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: airInstant,
      lastCheckAt: NOW - 10 * MINUTE,
    })
    assert.equal(justChecked.due, false)
    assert.equal(justChecked.lastCheckAgeMs, 10 * MINUTE)

    const overdue = resolveDiscoveryCadence({
      now: NOW,
      isComplete: false,
      nextAirInstantUtc: airInstant,
      lastCheckAt: NOW - 16 * MINUTE,
    })
    assert.equal(overdue.due, true)
  })
})

describe('nextAirInstantFromCalendar', () => {
  it('picks the earliest unaired episode of the tracked season', () => {
    const calendar = calendarWith([
      {season: 2, episode: 1, air: '2026-11-16T13:00:00.000Z', aired: true},
      {season: 2, episode: 2, air: '2026-11-30T13:00:00.000Z', aired: false},
      {season: 2, episode: 3, air: '2026-12-07T13:00:00.000Z', aired: false},
      {season: 3, episode: 1, air: '2026-11-20T13:00:00.000Z', aired: false},
    ])
    assert.equal(
      nextAirInstantFromCalendar(calendar, 2),
      '2026-11-30T13:00:00.000Z',
    )
  })

  it('ignores aired episodes and calendars without entries', () => {
    assert.equal(
      nextAirInstantFromCalendar(
        calendarWith([
          {season: 2, episode: 1, air: '2026-11-16T13:00:00.000Z', aired: true},
        ]),
        2,
      ),
      null,
    )
    assert.equal(nextAirInstantFromCalendar(null, 2), null)
  })
})
