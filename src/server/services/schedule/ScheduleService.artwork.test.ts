/**
 * ScheduleService.resolveArtworkForPost tests.
 *
 * Guards the "Episode Artwork says it was deleted" fix: when a moderator
 * edit round-trips through Reddit's markdown serialization, the embedded
 * figure can be lost (Reddit garbage-collects the orphaned media). The edit
 * handler then re-resolves artwork from the episode, falling back to the
 * show poster, so the "probably deleted" placeholder is repaired on save.
 */

import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {Episode} from '../../../shared/models/Episode.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import type {StorageService} from '../storage/StorageService.ts'
import {ScheduleService} from './ScheduleService.ts'

/** Minimal in-memory stand-in for the Devvit KV storage. */
class FakeStorage {
  private kv = new Map<string, string>()
  private hashes = new Map<string, Map<string, string>>()

  async set(key: string, value: string): Promise<void> {
    this.kv.set(key, value)
  }
  async get(key: string): Promise<string | null> {
    return this.kv.get(key) ?? null
  }
  async del(key: string): Promise<void> {
    this.kv.delete(key)
  }
  async hset(key: string, field: string, value: string): Promise<void> {
    let h = this.hashes.get(key)
    if (!h) {
      h = new Map()
      this.hashes.set(key, h)
    }
    h.set(field, value)
  }
  async hget(key: string, field: string): Promise<string | null> {
    return this.hashes.get(key)?.get(field) ?? null
  }
  async hgetall(key: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    const h = this.hashes.get(key)
    if (h) for (const [f, v] of h) out[f] = v
    return out
  }
  async hkeys(key: string): Promise<string[]> {
    return Array.from(this.hashes.get(key)?.keys() ?? [])
  }
  async hdel(key: string, fields: string[]): Promise<void> {
    const h = this.hashes.get(key)
    if (h) for (const f of fields) h.delete(f)
  }
  generateId(): string {
    return `id-${Math.random().toString(36).slice(2)}`
  }
}

function makeEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    id: 'ep1',
    showId: 'show1',
    externalId: 'ext1',
    seasonNumber: 2,
    episodeNumber: 2,
    title: 'A Perfect World',
    airDate: '2026-09-04',
    isAired: true,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
    ...overrides,
  }
}

function makeTrackedShow(
  overrides: Partial<TrackedShow['show']> = {},
): TrackedShow {
  return {
    id: 'ts1',
    show: {
      id: 'show1',
      title: 'Dark Matter',
      year: 2026,
      ...overrides,
    },
    subreddit: 'testsub',
    isActive: true,
    season: 2,
    postLeadTimeMinutes: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as TrackedShow
}

async function seed(
  storage: FakeStorage,
  episode: Episode | null,
  tracked: TrackedShow | null,
): Promise<void> {
  if (episode) {
    await storage.set(
      `episodes:index:id:${episode.id}`,
      `${episode.showId}|${episode.externalId}`,
    )
    await storage.hset(
      `episodes:${episode.showId}`,
      episode.externalId,
      JSON.stringify(episode),
    )
  }
  if (tracked) {
    await storage.set(`tracked:${tracked.id}`, JSON.stringify(tracked))
  }
}

const POST = {episodeId: 'ep1', trackedShowId: 'ts1'}

describe('ScheduleService.resolveArtworkForPost', () => {
  it('resolves the episode artwork when available', async () => {
    const storage = new FakeStorage()
    await seed(
      storage,
      makeEpisode({originalImageUrl: 'https://i.redd.it/episode.jpg'}),
      makeTrackedShow({originalImageUrl: 'https://i.redd.it/poster.jpg'}),
    )
    const service = new ScheduleService(storage as unknown as StorageService)
    assert.equal(
      await service.resolveArtworkForPost(POST),
      'https://i.redd.it/episode.jpg',
    )
  })

  it('falls back to the show poster when the episode has no image', async () => {
    const storage = new FakeStorage()
    await seed(
      storage,
      makeEpisode(),
      makeTrackedShow({
        originalImageUrl: 'https://i.redd.it/poster.jpg',
      }),
    )
    const service = new ScheduleService(storage as unknown as StorageService)
    assert.equal(
      await service.resolveArtworkForPost(POST),
      'https://i.redd.it/poster.jpg',
    )
  })

  it('returns undefined when the episode is unknown', async () => {
    const storage = new FakeStorage()
    await seed(
      storage,
      null,
      makeTrackedShow({
        originalImageUrl: 'https://i.redd.it/poster.jpg',
      }),
    )
    const service = new ScheduleService(storage as unknown as StorageService)
    assert.equal(await service.resolveArtworkForPost(POST), undefined)
  })

  it('returns undefined when neither episode nor show has any image', async () => {
    const storage = new FakeStorage()
    await seed(storage, makeEpisode(), makeTrackedShow())
    const service = new ScheduleService(storage as unknown as StorageService)
    assert.equal(await service.resolveArtworkForPost(POST), undefined)
  })
})
