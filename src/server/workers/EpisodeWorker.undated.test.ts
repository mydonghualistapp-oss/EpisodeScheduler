/**
 * EpisodeWorker: episodes with no known air date must not get a post.
 *
 * Drives discoverNewEpisodesForShow with stubbed calendar, repository and
 * storage collaborators. An undated episode (no airDateTimeUtc, no airDate)
 * must be skipped before a dedup key is claimed or a post is saved, while a
 * dated episode in the same season still gets its post.
 */

import assert from 'node:assert/strict'
import {beforeEach, describe, it} from 'node:test'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {EpisodeWorker} from './EpisodeWorker.ts'

class FakeStorage {
  private kv = new Map<string, string>()
  async get(key: string): Promise<string | null> {
    return this.kv.get(key) ?? null
  }
  async set(key: string, value: string): Promise<void> {
    this.kv.set(key, value)
  }
  async setIfNotExists(key: string, value: string): Promise<boolean> {
    if (this.kv.has(key)) return false
    this.kv.set(key, value)
    return true
  }
  async del(key: string): Promise<void> {
    this.kv.delete(key)
  }
  async hset(): Promise<void> {}
  async hget(): Promise<string | null> {
    return null
  }
  async hgetall(): Promise<Record<string, string>> {
    return {}
  }
  async hkeys(): Promise<string[]> {
    return []
  }
  async zadd(): Promise<void> {}
  async zrange(): Promise<never[]> {
    return []
  }
  async zrem(): Promise<void> {}
  async zscore(): Promise<null> {
    return null
  }
  async keys(): Promise<string[]> {
    return []
  }
}

const trackedShow = {
  id: 'tvmaze-72575',
  subreddit: 'testsub',
  season: 3,
  titleSeason: 3,
  isComplete: false,
  backfillAiredEpisodes: false,
  show: {
    id: 'tvmaze-72575',
    externalId: '72575',
    title: 'Return to Paradise',
    source: 'TVMaze',
  },
} as unknown as TrackedShow

function calendarEntry(
  episodeNumber: number,
  airDate: string,
  airDateTimeUtc: string | undefined,
) {
  return {
    externalId: `ext-${episodeNumber}`,
    seasonNumber: 3,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    airDate,
    airTime: undefined,
    airDateTimeUtc,
    isAired: false,
    runtime: undefined,
    summary: undefined,
    imageUrl: undefined,
    originalImageUrl: undefined,
  }
}

describe('EpisodeWorker undated episodes', () => {
  let storage: FakeStorage
  let worker: EpisodeWorker
  let savedPosts: string[]

  beforeEach(() => {
    storage = new FakeStorage()
    worker = new EpisodeWorker(storage as never)
    savedPosts = []

    // Dated Ep 3, undated Eps 4 and 5 (the streaming-only case).
    const entries = [
      calendarEntry(3, '2026-11-20', '2026-11-20T20:00:00.000Z'),
      calendarEntry(4, '', undefined),
      calendarEntry(5, '', undefined),
    ]
    const w = worker as unknown as Record<string, unknown>
    w.calendarResolver = {
      getCached: async () => null,
      resolveCalendar: async () => ({
        entries,
        resolutionStatus: 'ok',
        providersConsulted: ['TVMaze'],
        warnings: [],
      }),
    }
    w.episodeRepo = {
      getByExternalId: async () => null,
      upsert: async (ep: Record<string, unknown>) => ({
        ...ep,
        id: `ep-${ep.episodeNumber}`,
      }),
    }
    w.postRepo = {
      getByTrackedShowId: async () => [],
      save: async (post: {episodeId: string}) => {
        savedPosts.push(post.episodeId)
        return post
      },
    }
    // Skip the lifecycle hooks that are not under test.
    w.recordDiscoveryCheck = async () => {}
    w.reschedulePostOnAirTimeChange = async () => {}
  })

  it('does not create a post or claim a dedup key for an undated episode', async () => {
    await worker.discoverNewEpisodesForShow(trackedShow, true)

    assert.equal(
      await storage.get('post:dedup:testsub:tvmaze-72575:3:4'),
      null,
      'undated Ep 4 must not claim a dedup key',
    )
    assert.equal(
      await storage.get('post:dedup:testsub:tvmaze-72575:3:5'),
      null,
      'undated Ep 5 must not claim a dedup key',
    )
    assert.ok(
      await storage.get('post:dedup:testsub:tvmaze-72575:3:3'),
      'dated Ep 3 must still claim its dedup key',
    )
    assert.deepEqual(savedPosts, ['ep-3'])
  })

  it('reconciliation never records an undated episode at the current time', async () => {
    const undated = {
      id: 'ep-4',
      seasonNumber: 3,
      episodeNumber: 4,
      airDate: '',
      airTime: undefined,
      airDateTimeUtc: undefined,
      title: 'Episode 4',
    } as never
    const w = worker as unknown as Record<string, unknown>
    const saves: unknown[] = []
    w.postRepo = {
      save: async (post: unknown) => {
        saves.push(post)
        return post
      },
    }

    const reconciled = await (
      worker as unknown as {
        reconcileWithReddit: (...a: unknown[]) => Promise<boolean>
      }
    ).reconcileWithReddit(trackedShow, undated, 'post:dedup:x')

    assert.equal(reconciled, false, 'undated episode must not be reconciled')
    assert.deepEqual(saves, [], 'no ScheduledPost may be written for it')
  })
})
