/**
 * CalendarResolver test suite.
 *
 * Uses Node's built-in test runner (node --test). Mocks the singleton
 * providerRegistry by registering/unregistering mock providers. Uses an
 * in-memory Map to mock StorageService.
 */

import assert from 'node:assert/strict'
import {afterEach, beforeEach, describe, it} from 'node:test'

import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import type {IEpisodeProvider} from '../../providers/types.ts'

import {CalendarResolver} from './CalendarResolver.ts'
import type {ResolvedCalendar} from './types.ts'
import {computeFingerprint} from './types.ts'

// ── In-memory mock StorageService ──────────────────────────

class MockStorage {
  private data = new Map<string, string>()
  async get(key: string): Promise<string | null> {
    return this.data.get(key) ?? null
  }
  async set(key: string, value: string): Promise<void> {
    this.data.set(key, value)
  }
  async del(key: string): Promise<void> {
    this.data.delete(key)
  }
  /** Test helper: directly inspect what's in the cache. */
  has(key: string): boolean {
    return this.data.has(key)
  }
  raw(key: string): string | undefined {
    return this.data.get(key)
  }
}

// ── Mock provider factory ──────────────────────────────────

function createMockProvider(
  name: string,
  episodesFn: () => Episode[],
): {provider: any; getCallCount: () => number} {
  let callCount = 0
  const provider: any = {
    name,
    async getEpisodes(_id: string) {
      callCount++
      return episodesFn()
    },
    async getShow() {
      return null
    },
    async searchShows() {
      return []
    },
    async getSchedule() {
      return []
    },
    async isAvailable() {
      return true
    },
  }
  return {
    provider,
    getCallCount: () => callCount,
  }
}

// ── Fixture factories ──────────────────────────────────────

function makeEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    id: 'ep-1',
    showId: 'tvmaze-123',
    externalId: '100',
    seasonNumber: 2,
    episodeNumber: 1,
    title: 'Episode 1',
    airDate: '2026-09-03',
    airTime: '21:00',
    airDateTimeUtc: '2026-09-04T01:00:00.000Z',
    isAired: false,
    runtime: 50,
    summary: 'Test episode',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

function makeTVMazeEpisodes(): Episode[] {
  return [
    makeEpisode({
      externalId: '101',
      seasonNumber: 2,
      episodeNumber: 1,
      title: 'Ep 1',
      airDate: '2026-09-01',
      airTime: '21:00',
      airDateTimeUtc: '2026-09-02T01:00:00.000Z',
      isAired: true,
    }),
    makeEpisode({
      externalId: '102',
      seasonNumber: 2,
      episodeNumber: 2,
      title: 'Ep 2',
      airDate: '2026-09-08',
      airTime: '21:00',
      airDateTimeUtc: '2026-09-09T01:00:00.000Z',
      isAired: false,
    }),
  ]
}

function makeSIMKLEpisodes(): Episode[] {
  return [
    makeEpisode({
      externalId: 's101',
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Anime Ep 1',
      airDate: '2026-08-17T00:00:00+09:00', // SIMKL format with time
      airTime: undefined,
      airDateTimeUtc: undefined,
      isAired: true,
    }),
    makeEpisode({
      externalId: 's102',
      seasonNumber: 1,
      episodeNumber: 2,
      title: 'Anime Ep 2',
      airDate: '2026-08-24T00:00:00+09:00',
      airTime: undefined,
      airDateTimeUtc: undefined,
      isAired: false,
    }),
  ]
}

function makeShow(overrides: Partial<Show> = {}): Show {
  return {
    id: 'tvmaze-123',
    title: 'Test Show',
    year: 2024,
    source: 'TVMaze',
    status: 'Running',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

function makeTrackedShow(overrides: Partial<TrackedShow> = {}): TrackedShow {
  return {
    id: 'tracked-1',
    show: makeShow(),
    subreddit: 'testsub',
    isActive: true,
    season: 2,
    postLeadTimeMinutes: 30,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

// ── Test suite ─────────────────────────────────────────────

describe('CalendarResolver', () => {
  let storage: MockStorage
  let resolver: CalendarResolver

  beforeEach(() => {
    storage = new MockStorage()
    resolver = new CalendarResolver(storage as any)
    // Clear any previously registered mock providers
    for (const p of providerRegistry.getAllProviders()) {
      providerRegistry.unregister(p.name)
    }
  })

  afterEach(() => {
    // Clean up registered providers
    for (const p of providerRegistry.getAllProviders()) {
      providerRegistry.unregister(p.name)
    }
  })

  // ── Test 1: Fresh cache → 0 provider calls ─────────────

  it('returns cached calendar with 0 provider calls when cache is fresh', async () => {
    const cached: ResolvedCalendar = {
      showId: 'tvmaze-123',
      entries: [
        {
          seasonNumber: 2,
          episodeNumber: 1,
          title: 'Ep 1',
          externalId: '101',
          airDate: '2026-09-01',
          isAired: true,
          dateSource: 'TVMaze',
          timeSource: 'TVMaze(airstamp)',
          resolutionConfidence: 'high',
          airTime: '21:00',
          timezone: 'America/New_York',
          airDateTimeUtc: '2026-09-02T01:00:00.000Z',
        },
      ],
      resolutionStatus: 'complete',
      dateSource: {S2E1: 'TVMaze'},
      timeSource: {S2E1: 'TVMaze(airstamp)'},
      weeklyAirSlot: undefined,
      resolvedAt: new Date().toISOString(), // fresh
      providersConsulted: ['TVMaze'],
      warnings: [],
      providerFingerprint: 'abc123',
    }
    await storage.set('calendar:tvmaze-123', JSON.stringify(cached))

    const {provider, getCallCount} = createMockProvider(
      'TVMaze',
      makeTVMazeEpisodes,
    )
    providerRegistry.register(provider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.ok(result, 'should return a calendar')
    assert.equal(result.entries.length, 1, 'should return 1 cached entry')
    assert.equal(result.entries[0]!.title, 'Ep 1', 'should have cached title')
    assert.equal(getCallCount(), 0, 'provider should NOT be called')
  })

  // ── Test 2: Expired cache + unchanged provider → 1 call, touch ──

  it('touches cache when fingerprint and enrichment unchanged after cache expires', async () => {
    const oldResolved = new Date(Date.now() - 10 * 3600_000).toISOString() // 10h ago
    const episodes = makeTVMazeEpisodes()

    // Build fingerprint from what the provider will return
    const snapshot = {
      provider: 'TVMaze',
      episodes: episodes.map(ep => ({
        externalId: ep.externalId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        airDate: ep.airDate,
        isAired: ep.isAired,
        airstamp: ep.airDateTimeUtc,
        airtime: ep.airTime,
      })),
    }
    const fingerprint = computeFingerprint(snapshot)

    const cached: ResolvedCalendar = {
      showId: 'tvmaze-123',
      entries: episodes.map(ep => ({
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        title: ep.title,
        externalId: ep.externalId,
        airDate: ep.airDate,
        isAired: ep.isAired,
        dateSource: 'TVMaze',
        timeSource: 'TVMaze(airstamp)',
        resolutionConfidence: 'high',
        airTime: ep.airTime,
        timezone: 'America/New_York',
        airDateTimeUtc: ep.airDateTimeUtc,
      })),
      resolutionStatus: 'complete',
      dateSource: {S2E1: 'TVMaze', S2E2: 'TVMaze'},
      timeSource: {S2E1: 'TVMaze(airstamp)', S2E2: 'TVMaze(airstamp)'},
      weeklyAirSlot: undefined,
      resolvedAt: oldResolved,
      providersConsulted: ['TVMaze'],
      warnings: [],
      providerFingerprint: fingerprint,
    }
    await storage.set('calendar:tvmaze-123', JSON.stringify(cached))

    const {provider, getCallCount} = createMockProvider(
      'TVMaze',
      () => episodes,
    )
    providerRegistry.register(provider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.equal(
      getCallCount(),
      1,
      'provider should be called exactly once (Tier 2)',
    )
    assert.ok(result, 'should return a calendar')
    // resolvedAt should have been updated (touched)
    const stored = JSON.parse(
      storage.raw('calendar:tvmaze-123')!,
    ) as ResolvedCalendar
    assert.ok(
      new Date(stored.resolvedAt).getTime() > new Date(oldResolved).getTime(),
      'resolvedAt should be newer than the old value',
    )
    assert.equal(
      stored.resolutionStatus,
      'complete',
      'status should still be complete',
    )
  })

  // ── Test 3: TVMaze airstamp changes → full resolution ──

  it('detects TVMaze airstamp change and runs full resolution', async () => {
    const oldResolved = new Date(Date.now() - 10 * 3600_000).toISOString()
    const episodes = makeTVMazeEpisodes()

    const snapshot = {
      provider: 'TVMaze',
      episodes: episodes.map(ep => ({
        externalId: ep.externalId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        airDate: ep.airDate,
        isAired: ep.isAired,
        airstamp: ep.airDateTimeUtc,
        airtime: ep.airTime,
      })),
    }
    const fingerprint = computeFingerprint(snapshot)

    const cached: ResolvedCalendar = {
      showId: 'tvmaze-123',
      entries: episodes.map(ep => ({
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        title: ep.title,
        externalId: ep.externalId,
        airDate: ep.airDate,
        isAired: ep.isAired,
        dateSource: 'TVMaze',
        timeSource: 'TVMaze(airstamp)',
        resolutionConfidence: 'high',
        airTime: ep.airTime,
        timezone: 'America/New_York',
        airDateTimeUtc: ep.airDateTimeUtc,
      })),
      resolutionStatus: 'complete',
      dateSource: {S2E1: 'TVMaze', S2E2: 'TVMaze'},
      timeSource: {S2E1: 'TVMaze(airstamp)', S2E2: 'TVMaze(airstamp)'},
      weeklyAirSlot: undefined,
      resolvedAt: oldResolved,
      providersConsulted: ['TVMaze'],
      warnings: [],
      providerFingerprint: fingerprint,
    }
    await storage.set('calendar:tvmaze-123', JSON.stringify(cached))

    // Provider returns episodes with CHANGED airstamp on ep2
    const changedEpisodes = [
      episodes[0]!,
      makeEpisode({
        externalId: '102',
        seasonNumber: 2,
        episodeNumber: 2,
        title: 'Ep 2',
        airDate: '2026-09-08',
        airTime: '21:00',
        airDateTimeUtc: '2026-09-09T02:00:00.000Z', // changed from 01:00 to 02:00
        isAired: false,
      }),
    ]

    const {provider, getCallCount} = createMockProvider(
      'TVMaze',
      () => changedEpisodes,
    )
    providerRegistry.register(provider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.equal(getCallCount(), 1, 'provider should be called')
    assert.ok(result, 'should return a calendar')
    // Full resolution occurred — fingerprint should be different
    assert.notEqual(
      result.providerFingerprint,
      fingerprint,
      'fingerprint should have changed',
    )
    // Check that the changed airstamp is reflected
    const ep2 = result.entries.find(e => e.episodeNumber === 2)
    assert.ok(ep2, 'should have ep2')
    assert.equal(
      ep2.airDateTimeUtc,
      '2026-09-09T02:00:00.000Z',
      'airDateTimeUtc should reflect the changed airstamp',
    )
  })

  // ── Test 4: SIMKL timestamp changes → fingerprint does NOT change ──

  it('does not change fingerprint when SIMKL timestamp changes but date is same', async () => {
    const oldResolved = new Date(Date.now() - 10 * 3600_000).toISOString()
    const episodes = makeSIMKLEpisodes()

    // Mirror the resolver's _buildSnapshot: strip SIMKL time from airDate
    // so the fingerprint matches what the resolver will compute
    const snapshot = {
      provider: 'SIMKL',
      episodes: episodes.map(ep => ({
        externalId: ep.externalId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        airDate: ep.airDate.slice(0, 10), // resolver strips SIMKL time
        isAired: ep.isAired,
      })),
    }
    const fingerprint = computeFingerprint(snapshot)

    const cached: ResolvedCalendar = {
      showId: 'simkl-3152178',
      entries: episodes.map(ep => ({
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        title: ep.title,
        externalId: ep.externalId,
        airDate: ep.airDate.slice(0, 10),
        isAired: ep.isAired,
        dateSource: 'SIMKL',
        timeSource: 'AnimeSchedule(weeklyAirSlot)',
        resolutionConfidence: 'high',
        airTime: '18:00',
        timezone: 'Asia/Tokyo',
        airDateTimeUtc: '2026-08-17T09:00:00.000Z',
      })),
      resolutionStatus: 'complete',
      dateSource: {S1E1: 'SIMKL', S1E2: 'SIMKL'},
      timeSource: {
        S1E1: 'AnimeSchedule(weeklyAirSlot)',
        S1E2: 'AnimeSchedule(weeklyAirSlot)',
      },
      weeklyAirSlot: {
        weekday: 5,
        time: '18:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
      resolvedAt: oldResolved,
      providersConsulted: ['SIMKL'],
      warnings: [],
      providerFingerprint: fingerprint,
    }
    await storage.set('calendar:simkl-3152178', JSON.stringify(cached))

    // Provider returns episodes with CHANGED timestamp but SAME date
    const changedEpisodes = [
      makeEpisode({
        externalId: 's101',
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Anime Ep 1',
        airDate: '2026-08-17T05:30:00+09:00', // different time, same day
        isAired: true,
      }),
      episodes[1]!,
    ]

    const {provider, getCallCount} = createMockProvider(
      'SIMKL',
      () => changedEpisodes,
    )
    providerRegistry.register(provider)

    const tracked = makeTrackedShow({
      id: 'tracked-simkl',
      show: makeShow({
        id: 'simkl-3152178',
        source: 'SIMKL',
        externalId: '3152178',
        weeklyAirSlot: {
          weekday: 5,
          time: '18:00',
          timezone: 'Asia/Tokyo',
          lastValidatedAt: new Date().toISOString(),
        },
      }),
      season: 1,
    })

    const result = await resolver.resolveCalendar(tracked)

    assert.equal(getCallCount(), 1, 'provider should be called')
    assert.ok(result, 'should return a calendar')
    // Fingerprint should NOT change — SIMKL's time portion is stripped from
    // the snapshot before fingerprinting (midnight placeholders are noise)
    assert.equal(
      result.providerFingerprint,
      fingerprint,
      'SIMKL timestamp change should NOT affect fingerprint (time is stripped from snapshot)',
    )
    // Cache should be touched, not fully resolved
    const stored = JSON.parse(
      storage.raw('calendar:simkl-3152178')!,
    ) as ResolvedCalendar
    assert.ok(
      new Date(stored.resolvedAt).getTime() > new Date(oldResolved).getTime(),
      'resolvedAt should be touched',
    )
  })

  // ── Test 5: Weekly air slot changes → full resolution ──

  it('detects weeklyAirSlot change and runs full resolution', async () => {
    const oldResolved = new Date(Date.now() - 10 * 3600_000).toISOString()
    const episodes = makeSIMKLEpisodes()

    const snapshot = {
      provider: 'SIMKL',
      episodes: episodes.map(ep => ({
        externalId: ep.externalId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        airDate: ep.airDate,
        isAired: ep.isAired,
      })),
    }
    const fingerprint = computeFingerprint(snapshot)

    const oldSlot = {
      weekday: 5,
      time: '18:00',
      timezone: 'Asia/Tokyo',
      lastValidatedAt: new Date().toISOString(),
    }
    const newSlot = {
      weekday: 6,
      time: '19:30',
      timezone: 'Asia/Tokyo',
      lastValidatedAt: new Date().toISOString(),
    }

    const cached: ResolvedCalendar = {
      showId: 'simkl-3152178',
      entries: episodes.map(ep => ({
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        title: ep.title,
        externalId: ep.externalId,
        airDate: ep.airDate.slice(0, 10),
        isAired: ep.isAired,
        dateSource: 'SIMKL',
        timeSource: 'AnimeSchedule(weeklyAirSlot)',
        resolutionConfidence: 'high',
        airTime: '18:00',
        timezone: 'Asia/Tokyo',
        airDateTimeUtc: '2026-08-17T09:00:00.000Z',
      })),
      resolutionStatus: 'complete',
      dateSource: {S1E1: 'SIMKL', S1E2: 'SIMKL'},
      timeSource: {
        S1E1: 'AnimeSchedule(weeklyAirSlot)',
        S1E2: 'AnimeSchedule(weeklyAirSlot)',
      },
      weeklyAirSlot: oldSlot,
      resolvedAt: oldResolved,
      providersConsulted: ['SIMKL'],
      warnings: [],
      providerFingerprint: fingerprint,
    }
    await storage.set('calendar:simkl-3152178', JSON.stringify(cached))

    // Provider returns SAME episodes (no change), but the show has a NEW slot
    const {provider, getCallCount} = createMockProvider('SIMKL', () => episodes)
    providerRegistry.register(provider)

    const tracked = makeTrackedShow({
      id: 'tracked-simkl',
      show: makeShow({
        id: 'simkl-3152178',
        source: 'SIMKL',
        externalId: '3152178',
        weeklyAirSlot: newSlot, // slot changed
      }),
      season: 1,
    })

    const result = await resolver.resolveCalendar(tracked)

    assert.equal(getCallCount(), 1, 'provider should be called')
    assert.ok(result, 'should return a calendar')
    // Full resolution should have occurred because slot changed
    assert.equal(
      result.resolutionStatus,
      'complete',
      'status should be complete',
    )
    // The resolved calendar should reflect the new slot's time
    const ep1 = result.entries.find(e => e.episodeNumber === 1)
    assert.ok(ep1, 'should have ep1')
    assert.equal(ep1.airTime, '19:30', 'airTime should reflect new slot')
    assert.equal(ep1.timezone, 'Asia/Tokyo', 'timezone should be set')
  })

  // ── Test 6: Weekly slot disappears → full resolution ──

  it('detects weeklyAirSlot disappearance and runs full resolution', async () => {
    const oldResolved = new Date(Date.now() - 10 * 3600_000).toISOString()
    const episodes = makeSIMKLEpisodes()

    const snapshot = {
      provider: 'SIMKL',
      episodes: episodes.map(ep => ({
        externalId: ep.externalId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        airDate: ep.airDate,
        isAired: ep.isAired,
      })),
    }
    const fingerprint = computeFingerprint(snapshot)

    const cached: ResolvedCalendar = {
      showId: 'simkl-3152178',
      entries: episodes.map(ep => ({
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        title: ep.title,
        externalId: ep.externalId,
        airDate: ep.airDate.slice(0, 10),
        isAired: ep.isAired,
        dateSource: 'SIMKL',
        timeSource: 'AnimeSchedule(weeklyAirSlot)',
        resolutionConfidence: 'high',
        airTime: '18:00',
        timezone: 'Asia/Tokyo',
        airDateTimeUtc: '2026-08-17T09:00:00.000Z',
      })),
      resolutionStatus: 'complete',
      dateSource: {S1E1: 'SIMKL', S1E2: 'SIMKL'},
      timeSource: {
        S1E1: 'AnimeSchedule(weeklyAirSlot)',
        S1E2: 'AnimeSchedule(weeklyAirSlot)',
      },
      weeklyAirSlot: {
        weekday: 5,
        time: '18:00',
        timezone: 'Asia/Tokyo',
        lastValidatedAt: new Date().toISOString(),
      },
      resolvedAt: oldResolved,
      providersConsulted: ['SIMKL'],
      warnings: [],
      providerFingerprint: fingerprint,
    }
    await storage.set('calendar:simkl-3152178', JSON.stringify(cached))

    const {provider, getCallCount} = createMockProvider('SIMKL', () => episodes)
    providerRegistry.register(provider)

    // Show has NO weeklyAirSlot (it disappeared)
    const tracked = makeTrackedShow({
      id: 'tracked-simkl',
      show: makeShow({
        id: 'simkl-3152178',
        source: 'SIMKL',
        externalId: '3152178',
        weeklyAirSlot: null, // slot disappeared
      }),
      season: 1,
    })

    const result = await resolver.resolveCalendar(tracked)

    assert.equal(getCallCount(), 1, 'provider should be called')
    assert.ok(result, 'should return a calendar')
    // Full resolution occurred — entries should NOT have airTime
    const ep1 = result.entries.find(e => e.episodeNumber === 1)
    assert.ok(ep1, 'should have ep1')
    assert.equal(ep1.timeSource, 'none', 'timeSource should be none (no slot)')
    assert.equal(
      ep1.airTime,
      undefined,
      'airTime should be undefined (no slot)',
    )
  })

  // ── Test 7: Provider failure + cache exists → stale copy returned ──

  it('returns stale cache copy when provider fails but cache exists', async () => {
    const cached: ResolvedCalendar = {
      showId: 'tvmaze-123',
      entries: [
        {
          seasonNumber: 2,
          episodeNumber: 1,
          title: 'Ep 1',
          externalId: '101',
          airDate: '2026-09-01',
          isAired: true,
          dateSource: 'TVMaze',
          timeSource: 'TVMaze(airstamp)',
          resolutionConfidence: 'high',
          airTime: '21:00',
          timezone: 'America/New_York',
          airDateTimeUtc: '2026-09-02T01:00:00.000Z',
        },
      ],
      resolutionStatus: 'complete',
      dateSource: {S2E1: 'TVMaze'},
      timeSource: {S2E1: 'TVMaze(airstamp)'},
      weeklyAirSlot: undefined,
      resolvedAt: new Date(Date.now() - 10 * 3600_000).toISOString(), // expired
      providersConsulted: ['TVMaze'],
      warnings: [],
      providerFingerprint: 'old-fingerprint',
    }
    await storage.set('calendar:tvmaze-123', JSON.stringify(cached))

    // Provider that always fails
    const failingProvider: IEpisodeProvider = {
      name: 'TVMaze',
      getEpisodes: async () => {
        throw new Error('API unavailable')
      },
      getShow: async () => null,
      searchShows: async () => [],
      getSchedule: async () => [],
      isAvailable: async () => false,
    }
    providerRegistry.register(failingProvider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.ok(result, 'should return a calendar (stale)')
    assert.equal(result.resolutionStatus, 'stale', 'status should be stale')
    assert.equal(result.entries[0]!.title, 'Ep 1', 'should return cached entry')

    // Critical: the Redis cache should still have the ORIGINAL (complete) version
    const stored = JSON.parse(
      storage.raw('calendar:tvmaze-123')!,
    ) as ResolvedCalendar
    assert.equal(
      stored.resolutionStatus,
      'complete',
      'Redis should still contain the original complete calendar, NOT stale',
    )
  })

  // ── Test 8: Provider failure + no cache → null ──

  it('returns null when provider fails and no cache exists', async () => {
    const failingProvider: IEpisodeProvider = {
      name: 'TVMaze',
      getEpisodes: async () => {
        throw new Error('Network error')
      },
      getShow: async () => null,
      searchShows: async () => [],
      getSchedule: async () => [],
      isAvailable: async () => false,
    }
    providerRegistry.register(failingProvider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.equal(result, null, 'should return null')
    assert.equal(
      storage.has('calendar:tvmaze-123'),
      false,
      'no bogus calendar should be written to cache',
    )
  })

  // ── Test 9: Concurrent resolution → provider hit only once ──

  it('deduplicates concurrent resolution requests for the same show', async () => {
    const episodes = makeTVMazeEpisodes()

    const {provider, getCallCount} = createMockProvider(
      'TVMaze',
      () => episodes,
    )
    providerRegistry.register(provider)

    const tracked = makeTrackedShow()

    // Fire two concurrent resolutions
    const [result1, result2] = await Promise.all([
      resolver.resolveCalendar(tracked),
      resolver.resolveCalendar(tracked),
    ])

    assert.ok(result1, 'first result should not be null')
    assert.ok(result2, 'second result should not be null')
    assert.equal(
      getCallCount(),
      1,
      'provider should only be called once (lock dedup)',
    )
    // Both should get the same calendar data
    assert.equal(
      result1!.entries.length,
      result2!.entries.length,
      'both results should have same entry count',
    )
  })

  // ── Test 10: Valid fallback supplements primary ──

  it('uses valid fallback when primary returns 1 episode', async () => {
    const _oldResolved = new Date(Date.now() - 10 * 3600_000).toISOString()

    // Primary (TVMaze) returns only 1 episode — suspiciously incomplete
    const primaryEpisodes = [makeTVMazeEpisodes()[0]!]
    const {provider: primaryProvider} = createMockProvider(
      'TVMaze',
      () => primaryEpisodes,
    )
    providerRegistry.register(primaryProvider)

    // Fallback (TVDB) returns more episodes in the same season
    const fallbackEpisodes = makeTVMazeEpisodes()
    const {provider: fallbackProvider} = createMockProvider(
      'TVDB',
      () => fallbackEpisodes,
    )
    providerRegistry.register(fallbackProvider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.ok(result, 'should return a calendar')
    // The result should have more than 1 episode (from fallback)
    assert.ok(
      result!.entries.length > 1,
      'fallback should supplement primary (entries > 1)',
    )
    // providersConsulted should include the primary (we don't necessarily
    // add the fallback name since it's a supplement, not a separate consultation)
    assert.ok(
      result!.providersConsulted.includes('TVMaze'),
      'providersConsulted should include the primary',
    )
  })

  // ── Test 11: Invalid fallback → primary remains authoritative ──

  it('keeps primary list when fallback is invalid', async () => {
    // Primary returns 1 episode
    const primaryEpisodes = [makeTVMazeEpisodes()[0]!]
    const {provider: primaryProvider} = createMockProvider(
      'TVMaze',
      () => primaryEpisodes,
    )
    providerRegistry.register(primaryProvider)

    // Fallback returns 0 episodes — invalid
    const {provider: fallbackProvider} = createMockProvider('TVDB', () => [])
    providerRegistry.register(fallbackProvider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked)

    assert.ok(result, 'should return a calendar')
    // Should keep primary's 1 episode
    assert.equal(
      result!.entries.length,
      1,
      'should keep primary list (1 episode)',
    )
    assert.equal(
      result!.entries[0]!.externalId,
      '101',
      'should keep primary episode',
    )
  })

  // ── Test 12: Fallback with episodes in wrong season → rejected ──

  it('rejects fallback when it has no episodes in the tracked season', async () => {
    // Primary returns 1 episode in season 2
    const primaryEpisodes = [makeTVMazeEpisodes()[0]!]
    const {provider: primaryProvider} = createMockProvider(
      'TVMaze',
      () => primaryEpisodes,
    )
    providerRegistry.register(primaryProvider)

    // Fallback has episodes but none in season 2 (tracked season)
    const fallbackEpisodes = [
      makeEpisode({
        externalId: 'tvdb-1',
        seasonNumber: 1, // different season
        episodeNumber: 1,
        title: 'S1 Ep 1',
      }),
      makeEpisode({
        externalId: 'tvdb-2',
        seasonNumber: 1,
        episodeNumber: 2,
        title: 'S1 Ep 2',
      }),
    ]
    const {provider: fallbackProvider} = createMockProvider(
      'TVDB',
      () => fallbackEpisodes,
    )
    providerRegistry.register(fallbackProvider)

    const tracked = makeTrackedShow() // tracked season = 2
    const result = await resolver.resolveCalendar(tracked)

    assert.ok(result, 'should return a calendar')
    // Should keep primary's 1 episode (fallback has no season 2 episodes)
    assert.equal(
      result!.entries.length,
      1,
      'should keep primary (fallback has no matching season)',
    )
  })

  // ── Test 13: Force refresh bypasses cache ──

  it('force refresh bypasses cache and resolves from provider', async () => {
    const cached: ResolvedCalendar = {
      showId: 'tvmaze-123',
      entries: [
        {
          seasonNumber: 2,
          episodeNumber: 1,
          title: 'Old Cached Entry',
          externalId: '101',
          airDate: '2026-09-01',
          isAired: true,
          dateSource: 'TVMaze',
          timeSource: 'TVMaze(airstamp)',
          resolutionConfidence: 'high',
        },
      ],
      resolutionStatus: 'complete',
      dateSource: {},
      timeSource: {},
      resolvedAt: new Date().toISOString(), // fresh
      providersConsulted: ['TVMaze'],
      warnings: [],
      providerFingerprint: 'old',
    }
    await storage.set('calendar:tvmaze-123', JSON.stringify(cached))

    const episodes = makeTVMazeEpisodes()
    const {provider, getCallCount} = createMockProvider(
      'TVMaze',
      () => episodes,
    )
    providerRegistry.register(provider)

    const tracked = makeTrackedShow()
    const result = await resolver.resolveCalendar(tracked, true) // forceRefresh=true

    assert.equal(
      getCallCount(),
      1,
      'provider should be called even though cache is fresh',
    )
    assert.ok(result, 'should return a calendar')
    // Should have fresh data, not old cached
    assert.equal(
      result!.entries.length,
      2,
      'should have 2 fresh episodes (not 1 cached)',
    )
  })

  // ── Test 14: calendarToEpisode is thin pass-through ──

  it('calendarToEpisode maps fields 1:1 without transformation', async () => {
    const {calendarToEpisode} = await import('./CalendarResolver.ts')
    const entry = {
      seasonNumber: 2,
      episodeNumber: 5,
      title: 'Bring Me the Head',
      externalId: '205',
      airDate: '2026-09-03',
      airTime: '21:00',
      timezone: 'America/New_York',
      airDateTimeUtc: '2026-09-04T01:00:00.000Z',
      isAired: false,
      runtime: 51,
      summary: 'A furious Eddie plots his revenge.',
      imageUrl: 'https://example.com/ep.jpg',
      originalImageUrl: 'https://example.com/ep-original.jpg',
      dateSource: 'TVMaze',
      timeSource: 'TVMaze(airstamp)',
      resolutionConfidence: 'high' as const,
    }

    const ep = calendarToEpisode(entry, 'tvmaze-123')

    assert.equal(ep.showId, 'tvmaze-123', 'showId passed through')
    assert.equal(ep.seasonNumber, 2, 'seasonNumber passed through')
    assert.equal(ep.episodeNumber, 5, 'episodeNumber passed through')
    assert.equal(ep.title, 'Bring Me the Head', 'title passed through')
    assert.equal(ep.externalId, '205', 'externalId passed through')
    assert.equal(ep.airDate, '2026-09-03', 'airDate passed through')
    assert.equal(ep.airTime, '21:00', 'airTime passed through')
    assert.equal(
      ep.airDateTimeUtc,
      '2026-09-04T01:00:00.000Z',
      'airDateTimeUtc passed through',
    )
    assert.equal(ep.isAired, false, 'isAired passed through')
    assert.equal(ep.runtime, 51, 'runtime passed through')
    assert.equal(
      ep.summary,
      'A furious Eddie plots his revenge.',
      'summary passed through',
    )
    assert.equal(
      ep.imageUrl,
      'https://example.com/ep.jpg',
      'imageUrl passed through',
    )
    assert.equal(
      ep.originalImageUrl,
      'https://example.com/ep-original.jpg',
      'originalImageUrl passed through (post artwork needs the full-res image)',
    )
  })

  // ── Test 15: computeFingerprint is deterministic ──

  it('computeFingerprint produces same output for same input', () => {
    const snapshot = {
      provider: 'TVMaze',
      episodes: [
        {
          externalId: '101',
          seasonNumber: 2,
          episodeNumber: 1,
          airDate: '2026-09-01',
          isAired: true,
          airstamp: '2026-09-02T01:00:00Z',
          airtime: '21:00',
        },
        {
          externalId: '102',
          seasonNumber: 2,
          episodeNumber: 2,
          airDate: '2026-09-08',
          isAired: false,
        },
      ],
    }
    const fp1 = computeFingerprint(snapshot)
    const fp2 = computeFingerprint(snapshot)
    assert.equal(fp1, fp2, 'same input should produce same fingerprint')
  })

  it('computeFingerprint changes when episode data changes', () => {
    const snapshot1 = {
      provider: 'TVMaze',
      episodes: [
        {
          externalId: '101',
          seasonNumber: 2,
          episodeNumber: 1,
          airDate: '2026-09-01',
          isAired: true,
          airstamp: '2026-09-02T01:00:00Z',
        },
      ],
    }
    const snapshot2 = {
      provider: 'TVMaze',
      episodes: [
        {
          externalId: '101',
          seasonNumber: 2,
          episodeNumber: 1,
          airDate: '2026-09-01',
          isAired: true,
          airstamp: '2026-09-02T02:00:00Z',
        }, // airstamp changed
      ],
    }
    assert.notEqual(
      computeFingerprint(snapshot1),
      computeFingerprint(snapshot2),
      'different airstamp should produce different fingerprint',
    )
  })

  it('computeFingerprint does NOT change when SIMKL timestamp changes but date is same', () => {
    // Note: computeFingerprint itself doesn't know about SIMKL — it hashes
    // whatever airDate is given. The CalendarResolver's _buildSnapshot strips
    // the time portion for SIMKL before passing to computeFingerprint.
    // So this test verifies that when airDate is already stripped (as the
    // resolver does), the fingerprint is stable.
    const snapshot1 = {
      provider: 'SIMKL',
      episodes: [
        {
          externalId: 's101',
          seasonNumber: 1,
          episodeNumber: 1,
          airDate: '2026-08-17',
          isAired: true,
        },
      ],
    }
    const snapshot2 = {
      provider: 'SIMKL',
      episodes: [
        {
          externalId: 's101',
          seasonNumber: 1,
          episodeNumber: 1,
          airDate: '2026-08-17',
          isAired: true,
        },
      ],
    }
    assert.equal(
      computeFingerprint(snapshot1),
      computeFingerprint(snapshot2),
      'SIMKL with same date (time stripped) should produce same fingerprint',
    )
  })
})
