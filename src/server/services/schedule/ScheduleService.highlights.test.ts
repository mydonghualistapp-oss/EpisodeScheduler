/**
 * ScheduleService Community Highlights lifecycle tests.
 *
 * Drives the scheduler tick with a fake storage + fake Reddit service to prove
 * that a pinned episode thread whose window has elapsed is:
 *   1. unpinned (Post.unsticky), and
 *   2. reverted from the Event flair to the show's regular flair,
 * while a still-live thread is left untouched.
 */

import assert from 'node:assert/strict'
import {beforeEach, describe, it} from 'node:test'
import type {ScheduledPost} from '../../../shared/models/ScheduledPost.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import type {RedditPostService} from '../reddit/RedditPostService.ts'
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
  async mget(keys: string[]): Promise<(string | null)[]> {
    return keys.map(k => this.kv.get(k) ?? null)
  }
  async del(key: string): Promise<void> {
    this.kv.delete(key)
  }
  async setIfNotExists(key: string, value: string): Promise<boolean> {
    if (this.kv.has(key)) return false
    this.kv.set(key, value)
    return true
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

const PAST = () => new Date(Date.now() - 60_000).toISOString()
const FUTURE = () => new Date(Date.now() + 3_600_000).toISOString()

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'p1',
    trackedShowId: 'ts1',
    episodeId: 'ep1',
    redditPostId: 't3_ep',
    subreddit: 'testsub',
    title: 'Show S1E1 | Episode Discussion',
    scheduledAt: '2026-08-24T12:00:00Z',
    postedAt: '2026-08-24T12:00:00Z',
    status: 'posted',
    retryCount: 0,
    maxRetries: 3,
    stickyActive: true,
    stickyUntil: PAST(),
    eventFlairActive: true,
    createdAt: new Date('2026-08-24T12:00:00Z'),
    updatedAt: new Date('2026-08-24T12:00:00Z'),
    ...overrides,
  }
}

function makeTrackedShow(flairTemplateId?: string): TrackedShow {
  return {
    id: 'ts1',
    show: {id: 'show1', title: 'Show', year: 2026},
    subreddit: 'testsub',
    isActive: true,
    season: 1,
    postLeadTimeMinutes: 0,
    ...(flairTemplateId ? {flairTemplateId} : {}),
    createdAt: new Date(),
    updatedAt: new Date(),
  } as TrackedShow
}

interface RedditCalls {
  unsticky: string[]
  flair: [string, string][]
  removedFlair: [string, string][]
}

function makeReddit(calls: RedditCalls): RedditPostService {
  return {
    async unstickyPost(id: string): Promise<void> {
      calls.unsticky.push(id)
    },
    async assignPostFlair(id: string, flair: string): Promise<void> {
      calls.flair.push([id, flair])
    },
    async removePostFlair(sub: string, id: string): Promise<void> {
      calls.removedFlair.push([sub, id])
    },
  } as unknown as RedditPostService
}

/** Seed a pinned, Event-flaired posted thread into storage. */
async function seedPinned(
  storage: FakeStorage,
  post: ScheduledPost,
  tracked: TrackedShow,
): Promise<void> {
  await storage.set(`scheduled:${post.id}`, JSON.stringify(post))
  await storage.hset(`scheduled:status:${post.status}`, post.id, '1')
  await storage.set(`tracked:${tracked.id}`, JSON.stringify(tracked))
  await storage.hset(
    'sticky:active',
    post.id,
    JSON.stringify({
      until: post.stickyUntil,
      subreddit: post.subreddit,
    }),
  )
}

describe('ScheduleService Community Highlights lifecycle', () => {
  let storage: FakeStorage
  let calls: RedditCalls
  let service: ScheduleService

  beforeEach(() => {
    storage = new FakeStorage()
    calls = {unsticky: [], flair: [], removedFlair: []}
    service = new ScheduleService(storage as unknown as StorageService)
    service.setRedditPostService(makeReddit(calls))
  })

  it('unpins an expired thread and reverts the Event flair to the regular flair', async () => {
    const post = makePost({stickyUntil: PAST()})
    await seedPinned(storage, post, makeTrackedShow('flair-regular'))

    await service.processScheduleTick([])

    assert.deepEqual(
      calls.unsticky,
      ['t3_ep'],
      'expected the thread to be unpinned',
    )
    assert.deepEqual(
      calls.flair,
      [['t3_ep', 'flair-regular']],
      'expected the Event flair to revert to the show regular flair',
    )

    const saved = JSON.parse(
      (await storage.get('scheduled:p1')) as string,
    ) as ScheduledPost
    assert.equal(saved.stickyActive, false)
    assert.equal(saved.eventFlairActive, false)
    assert.equal(saved.stickyUntil, undefined)

    assert.deepEqual(
      await storage.hgetall('sticky:active'),
      {},
      'expected the sticky index entry to be removed',
    )
  })

  it('clears the flair entirely when no regular flair is configured', async () => {
    const post = makePost({stickyUntil: PAST()})
    await seedPinned(storage, post, makeTrackedShow()) // no per-show flair

    await service.processScheduleTick([])

    assert.deepEqual(calls.unsticky, ['t3_ep'])
    assert.deepEqual(calls.removedFlair, [['testsub', 't3_ep']])
    assert.deepEqual(calls.flair, [])
  })

  it('leaves a still-live pinned thread untouched', async () => {
    const post = makePost({stickyUntil: FUTURE()})
    await seedPinned(storage, post, makeTrackedShow('flair-regular'))

    await service.processScheduleTick([])

    assert.deepEqual(calls.unsticky, [])
    assert.deepEqual(calls.flair, [])
    const saved = JSON.parse(
      (await storage.get('scheduled:p1')) as string,
    ) as ScheduledPost
    assert.equal(saved.stickyActive, true)
    assert.equal(saved.eventFlairActive, true)
  })

  it('prunes an index entry whose post record no longer exists', async () => {
    await storage.hset(
      'sticky:active',
      'gone',
      JSON.stringify({until: PAST(), subreddit: 'testsub'}),
    )

    await service.processScheduleTick([])

    assert.deepEqual(await storage.hgetall('sticky:active'), {})
  })
})
