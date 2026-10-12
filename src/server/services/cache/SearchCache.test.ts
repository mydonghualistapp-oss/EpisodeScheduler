/**
 * SearchCache test suite.
 *
 * Covers all 11 scenarios from the audit:
 * 1. Cache hit → 0 provider calls
 * 2. Cache miss → exactly 1 provider call
 * 3. Repeated identical searches → 1 provider call
 * 4. Query normalization → same cache key
 * 5. Two concurrent identical searches → 1 provider call
 * 6. Search provider 429 → graceful failure
 * 7. Search provider 429 → existing calendar remains usable
 * 8. Cache expiration → provider called again
 * 9. Different providers have isolated cache keys
 * 10. Existing CalendarResolver tests still pass (run separately)
 * 11. Existing concurrency/dedup tests still pass (run separately)
 */

import assert from 'node:assert/strict'
import {beforeEach, describe, it} from 'node:test'

import {normalizeQuery, SearchCache} from './SearchCache.ts'

describe('SearchCache', () => {
  let cache: SearchCache

  beforeEach(() => {
    cache = new SearchCache(5_000) // 5s TTL for tests
  })

  // ── Scenario 1: Cache hit → 0 provider calls ──────────

  it('returns cached result with 0 provider calls when cache is fresh', async () => {
    let callCount = 0
    await cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
      callCount++
      return [{title: 'Dark Matter'}]
    })

    // Second call should hit cache
    const result = await cache.getOrCompute(
      'SIMKL',
      'Dark Matter',
      async () => {
        callCount++
        return [{title: 'Dark Matter'}]
      },
    )

    assert.equal(callCount, 1, 'compute function should only be called once')
    assert.deepEqual(result, [{title: 'Dark Matter'}])
  })

  // ── Scenario 2: Cache miss → exactly 1 provider call ──

  it('calls provider exactly once on cache miss', async () => {
    let callCount = 0
    const result = await cache.getOrCompute('SIMKL', 'new query', async () => {
      callCount++
      return [{title: 'Result'}]
    })

    assert.equal(callCount, 1, 'compute should be called exactly once')
    assert.deepEqual(result, [{title: 'Result'}])
  })

  // ── Scenario 3: Repeated identical searches → 1 call ──

  it('deduplicates repeated identical searches within TTL', async () => {
    let callCount = 0

    // Simulate repeated identical searches
    for (let i = 0; i < 5; i++) {
      await cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
        callCount++
        return [{title: 'Dark Matter'}]
      })
    }

    assert.equal(
      callCount,
      1,
      '5 identical searches should produce only 1 provider call',
    )
  })

  // ── Scenario 4: Query normalization → same cache key ──

  it('normalizes queries so variants map to same cache entry', async () => {
    let callCount = 0

    await cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
      callCount++
      return [{title: 'Dark Matter'}]
    })
    await cache.getOrCompute('SIMKL', ' dark matter ', async () => {
      callCount++
      return [{title: 'Dark Matter'}]
    })
    await cache.getOrCompute('SIMKL', 'DARK MATTER', async () => {
      callCount++
      return [{title: 'Dark Matter'}]
    })
    await cache.getOrCompute('SIMKL', 'dark  matter', async () => {
      callCount++
      return [{title: 'Dark Matter'}]
    })

    assert.equal(
      callCount,
      1,
      'all normalized variants should hit the same cache entry',
    )
  })

  // ── Scenario 5: Two concurrent identical searches → 1 call ──

  it('deduplicates two concurrent identical searches to 1 provider call', async () => {
    let callCount = 0

    // Fire two concurrent requests for the same query
    const [result1, result2] = await Promise.all([
      cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
        callCount++
        // Simulate network latency
        await new Promise(r => setTimeout(r, 50))
        return [{title: 'Dark Matter'}]
      }),
      cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
        callCount++
        await new Promise(r => setTimeout(r, 50))
        return [{title: 'Dark Matter'}]
      }),
    ])

    assert.equal(
      callCount,
      1,
      'concurrent identical requests should produce only 1 provider call',
    )
    assert.deepEqual(
      result1,
      result2,
      'both callers should get the same result',
    )
  })

  it('deduplicates three concurrent identical searches to 1 provider call', async () => {
    let callCount = 0

    const [r1, r2, r3] = await Promise.all([
      cache.getOrCompute('SIMKL', 'test', async () => {
        callCount++
        await new Promise(r => setTimeout(r, 30))
        return ['a']
      }),
      cache.getOrCompute('SIMKL', 'test', async () => {
        callCount++
        await new Promise(r => setTimeout(r, 30))
        return ['b']
      }),
      cache.getOrCompute('SIMKL', 'test', async () => {
        callCount++
        await new Promise(r => setTimeout(r, 30))
        return ['c']
      }),
    ])

    assert.equal(
      callCount,
      1,
      '3 concurrent identical requests → 1 provider call',
    )
    assert.deepEqual(r1, r2)
    assert.deepEqual(r2, r3)
  })

  // ── Scenario 6: Search provider 429 → graceful failure ──

  it('propagates provider errors without corrupting cache', async () => {
    let callCount = 0

    // First call fails
    await assert.rejects(
      () =>
        cache.getOrCompute('SIMKL', 'failing query', async () => {
          callCount++
          throw new Error('HTTP 429: Too Many Requests')
        }),
      {message: 'HTTP 429: Too Many Requests'},
    )

    // Second call should retry (not return cached error)
    const result = await cache.getOrCompute(
      'SIMKL',
      'failing query',
      async () => {
        callCount++
        return [{title: 'Recovered'}]
      },
    )

    assert.equal(
      callCount,
      2,
      'should retry after failure, not return cached error',
    )
    assert.deepEqual(result, [{title: 'Recovered'}])
  })

  // ── Scenario 7: Search provider 429 → calendar usable ──
  // This is verified by architecture, not by SearchCache directly.
  // SearchService and CalendarResolver are independent. A SIMKL 429
  // in search cannot affect calendar:{showId} or the scheduler.
  // This test verifies the isolation by checking that the cache
  // doesn't store error results.

  it('does not cache error results — next call retries', async () => {
    let callCount = 0

    // Fail twice
    for (let i = 0; i < 2; i++) {
      await assert.rejects(() =>
        cache.getOrCompute('SIMKL', 'error query', async () => {
          callCount++
          throw new Error('SIMKL 429')
        }),
      )
    }

    // Third call should still retry
    const result = await cache.getOrCompute(
      'SIMKL',
      'error query',
      async () => {
        callCount++
        return [{title: 'OK'}]
      },
    )

    assert.equal(
      callCount,
      3,
      'each failed call should retry, not use cached error',
    )
    assert.deepEqual(result, [{title: 'OK'}])
  })

  // ── Scenario 8: Cache expiration → provider called again ──

  it('calls provider again after TTL expires', async () => {
    const shortCache = new SearchCache(1) // 1ms TTL
    let callCount = 0

    await shortCache.getOrCompute('SIMKL', 'expiring', async () => {
      callCount++
      return ['first']
    })

    // Wait for TTL to expire
    await new Promise(r => setTimeout(r, 10))

    const result = await shortCache.getOrCompute(
      'SIMKL',
      'expiring',
      async () => {
        callCount++
        return ['second']
      },
    )

    assert.equal(callCount, 2, 'should re-compute after TTL expires')
    assert.deepEqual(result, ['second'])
  })

  // ── Scenario 9: Different providers have isolated keys ──

  it('different providers have separate cache entries', async () => {
    let tvmazeCalls = 0
    let simklCalls = 0

    await cache.getOrCompute('TVMaze', 'Dark Matter', async () => {
      tvmazeCalls++
      return [{source: 'TVMaze'}]
    })
    await cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
      simklCalls++
      return [{source: 'SIMKL'}]
    })

    assert.equal(tvmazeCalls, 1, 'TVMaze should be called')
    assert.equal(simklCalls, 1, 'SIMKL should be called')

    // Second round — both should hit cache
    await cache.getOrCompute('TVMaze', 'Dark Matter', async () => {
      tvmazeCalls++
      return []
    })
    await cache.getOrCompute('SIMKL', 'Dark Matter', async () => {
      simklCalls++
      return []
    })

    assert.equal(tvmazeCalls, 1, 'TVMaze should still be cached')
    assert.equal(simklCalls, 1, 'SIMKL should still be cached')
  })

  // ── Additional: normalizeQuery unit tests ──────────────

  it('normalizeQuery lowercases', () => {
    assert.equal(normalizeQuery('Dark Matter'), 'dark matter')
    assert.equal(normalizeQuery('DARK MATTER'), 'dark matter')
  })

  it('normalizeQuery strips whitespace', () => {
    assert.equal(normalizeQuery('  dark matter  '), 'dark matter')
    assert.equal(normalizeQuery('dark   matter'), 'dark matter')
  })

  it('normalizeQuery strips punctuation', () => {
    assert.equal(normalizeQuery('Dark Matter!'), 'dark matter')
    assert.equal(
      normalizeQuery('The Witcher: Blood Origin'),
      'the witcher blood origin',
    )
  })

  it('normalizeQuery preserves non-Latin characters', () => {
    assert.equal(normalizeQuery('進擊的巨人'), '進擊的巨人')
  })

  // ── Additional: provider isolation edge cases ──────────

  it('invalidateProvider clears only that provider', async () => {
    let tvmazeCalls = 0
    let simklCalls = 0

    await cache.getOrCompute('TVMaze', 'test', async () => {
      tvmazeCalls++
      return []
    })
    await cache.getOrCompute('SIMKL', 'test', async () => {
      simklCalls++
      return []
    })

    cache.invalidateProvider('TVMaze')

    await cache.getOrCompute('TVMaze', 'test', async () => {
      tvmazeCalls++
      return []
    })
    await cache.getOrCompute('SIMKL', 'test', async () => {
      simklCalls++
      return []
    })

    assert.equal(tvmazeCalls, 2, 'TVMaze should re-compute')
    assert.equal(simklCalls, 1, 'SIMKL should still be cached')
  })

  it('clear() empties entire cache', async () => {
    let callCount = 0
    await cache.getOrCompute('SIMKL', 'test', async () => {
      callCount++
      return []
    })
    cache.clear()
    await cache.getOrCompute('SIMKL', 'test', async () => {
      callCount++
      return []
    })
    assert.equal(callCount, 2, 'should re-compute after clear')
  })

  // ── Additional: concurrent failure doesn't break cache ──

  it('concurrent failure allows subsequent success', async () => {
    let callCount = 0

    // Both fail concurrently
    await Promise.allSettled([
      cache.getOrCompute('SIMKL', 'fail', async () => {
        callCount++
        throw new Error('fail 1')
      }),
      cache.getOrCompute('SIMKL', 'fail', async () => {
        callCount++
        throw new Error('fail 2')
      }),
    ])

    // Should be able to retry successfully
    const result = await cache.getOrCompute('SIMKL', 'fail', async () => {
      callCount++
      return [{title: 'recovered'}]
    })

    // 2 concurrent requests share the in-flight lock → 1 compute call.
    // The failure clears the lock, so the retry is 1 more call. Total = 2.
    assert.equal(callCount, 2, '1 in-flight failure + 1 retry = 2 calls')
    assert.deepEqual(result, [{title: 'recovered'}])
  })
})
