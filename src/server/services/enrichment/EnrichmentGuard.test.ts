/** Node test runner suite for EnrichmentGuard. */

import assert from 'node:assert/strict'
import {beforeEach, describe, it} from 'node:test'

import {
  canRunNow,
  ENRICHMENT_TYPE,
  EnrichmentGuard,
  type EnrichmentStorage,
  resetEnrichmentGuard,
  runOrWait,
} from './EnrichmentGuard.ts'

/** In-memory fake of the StorageService surface the guard touches. */
function makeStorage(): EnrichmentStorage & {data: Map<string, string>} {
  const data = new Map<string, string>()
  return {
    data,
    async get(key: string) {
      return data.get(key) ?? null
    },
    async set(key: string, value: string) {
      data.set(key, value)
    },
  }
}

// Minimal TrackedShow-like fixture (only .show.id and .isComplete are used).
// The guard's cooldown/in-flight state is module-global and keyed by show id,
// so every show must get a UNIQUE id — otherwise a successful enrichment in
// one test leaves a 6h cooldown that silently skips later tests.
let showSeq = 0
function makeShow(
  title: string,
  isComplete = false,
): {id: string; title: string; isComplete: boolean} {
  showSeq++
  return {id: `tm-${title.replace(/\s+/g, '-')}-${showSeq}`, title, isComplete}
}

function makeTracked(show: ReturnType<typeof makeShow>): {
  id: string
  show: typeof show
  isComplete: boolean
} {
  return {id: `tracked-${show.id}`, show, isComplete: show.isComplete}
}

describe('EnrichmentGuard', () => {
  beforeEach(() => {
    resetEnrichmentGuard()
  })

  it('minimal: a single enrichment call invokes the enrichFn', async () => {
    let invoked = false
    const tracked = makeTracked(makeShow('Minimal'))
    const result = await runOrWait(tracked, async () => {
      invoked = true
      return true
    })
    assert.strictEqual(invoked, true, 'enrichFn must have been invoked')
    assert.strictEqual(result, true)
  })

  it('two concurrent enrichment calls for the same show result in one provider request', async () => {
    let providerCalls = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    const enrich = () =>
      runOrWait(tracked, async () => {
        providerCalls++
        return true
      })

    const [r1, r2] = await Promise.all([enrich(), enrich()])
    assert.strictEqual(r1, true)
    assert.strictEqual(r2, true)
    assert.strictEqual(
      providerCalls,
      1,
      'concurrent calls should share one provider request',
    )
  })

  it('three concurrent calls also result in one provider request', async () => {
    let providerCalls = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    const enrich = () =>
      runOrWait(tracked, async () => {
        providerCalls++
        return true
      })

    const results = await Promise.all([enrich(), enrich(), enrich()])
    assert.deepStrictEqual(results, [true, true, true])
    assert.strictEqual(
      providerCalls,
      1,
      '3 concurrent calls should share one provider request',
    )
  })

  it('a second enrichment within cooldown does not call the provider', async () => {
    let providerCalls = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    const first = await runOrWait(tracked, async () => {
      providerCalls++
      return true
    })
    assert.strictEqual(first, true)
    assert.strictEqual(providerCalls, 1)

    // Within 6h cooldown: should skip without calling the provider.
    const second = await runOrWait(tracked, async () => {
      providerCalls++
      return false
    })
    assert.strictEqual(second, false, 'should be skipped by cooldown')
    assert.strictEqual(providerCalls, 1, 'provider should not be called again')
  })

  it('different shows can enrich independently', async () => {
    let providerCalls = 0
    const dark = makeTracked(makeShow('Dark Matter'))
    const gent = makeTracked(makeShow('The Gentlemen'))

    const enrichOne = (tracked: typeof dark) =>
      runOrWait(tracked, async () => {
        providerCalls++
        return true
      })

    const [r1, r2] = await Promise.all([enrichOne(dark), enrichOne(gent)])
    assert.strictEqual(r1, true)
    assert.strictEqual(r2, true)
    // Each show independently called the provider.
    assert.strictEqual(
      providerCalls,
      2,
      'two different shows should each call the provider',
    )
  })

  it('force refresh bypasses the cooldown', async () => {
    let providerCalls = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    await runOrWait(tracked, async () => {
      providerCalls++
      return true
    })
    assert.strictEqual(providerCalls, 1)

    // Force refresh: should call the provider again even though cooldown is set.
    const forced = await runOrWait(
      tracked,
      async () => {
        providerCalls++
        return true
      },
      {force: true},
    )
    assert.strictEqual(forced, true)
    assert.strictEqual(providerCalls, 2, 'force should bypass cooldown')
  })

  it('failed enrichment does not set the successful-enrichment timestamp', async () => {
    let attempts = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    const first = await runOrWait(tracked, async () => {
      attempts++
      return false // failure
    })
    assert.strictEqual(first, false, 'failed enrichment returns false')
    assert.strictEqual(attempts, 1)

    // The guard timestamp must NOT have been set, so a retry is possible.
    assert.ok(await canRunNow(tracked), 'retry should be allowed after failure')

    const second = await runOrWait(tracked, async () => {
      attempts++
      return true
    })
    assert.strictEqual(second, true)
    assert.strictEqual(attempts, 2)
  })

  it('a later retry is possible after a failure', async () => {
    const tracked = makeTracked(makeShow('Dark Matter'))

    const first = await runOrWait(tracked, async () => false)
    assert.strictEqual(first, false)

    // Immediately after failure, the guard should still allow a retry.
    assert.ok(
      await canRunNow(tracked),
      'canRunNow should return true after failure',
    )

    const second = await runOrWait(tracked, async () => true)
    assert.strictEqual(second, true)
  })

  it('completed shows use the longer cooldown (configurable)', async () => {
    const active = makeTracked(makeShow('Active Show', false))
    const completed = makeTracked(makeShow('Completed Show', true))

    assert.ok(await canRunNow(active), 'active show can enrich initially')
    assert.ok(await canRunNow(completed), 'completed show can enrich initially')

    // Run both.
    await Promise.all([
      runOrWait(active, async () => true),
      runOrWait(completed, async () => true, {
        config: {completedCooldownMs: 24 * 3600_000},
      }),
    ])

    // Both cooldowns are now set; both should be blocked immediately.
    assert.ok(!(await canRunNow(active)), 'active show blocked by cooldown')
    assert.ok(
      !(await canRunNow(completed)),
      'completed show blocked by cooldown',
    )
  })

  it('enrichment passes through the global SIMKL rate limiter', async () => {
    // The guard does NOT implement its own SIMKL limiter.
    // The caller's enrichment function is responsible for calling trackSimklRequest().
    let simklCalls = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    const result = await runOrWait(tracked, async () => {
      simklCalls++
      if (simklCalls > 1) return false // would be blocked by a real limiter
      return true
    })

    assert.strictEqual(result, true)
    assert.strictEqual(simklCalls, 1, 'guard did not bypass the limiter')
  })

  it('a SIMKL 429 does not cause an enrichment retry loop', async () => {
    let attempts = 0
    const tracked = makeTracked(makeShow('Dark Matter'))

    // Three sequential calls, each returning false (simulates SIMKL 429 / no match).
    // Each call is a separate runOrWait invocation — no cooldown is set on failure,
    // so all three should be attempted. The global SIMKL limiter (trackSimklRequest)
    // is the one that would actually block repeated requests.
    const r1 = await runOrWait(tracked, async () => {
      attempts++
      return false
    })
    const r2 = await runOrWait(tracked, async () => {
      attempts++
      return false
    })
    const r3 = await runOrWait(tracked, async () => {
      attempts++
      return false
    })

    assert.strictEqual(attempts, 3, '3 failed calls should each be attempted')
    assert.strictEqual(r1, false)
    assert.strictEqual(r2, false)
    assert.strictEqual(r3, false)

    // Also verify no cooldown was set: canRunNow should still allow a retry.
    assert.ok(
      await canRunNow(tracked),
      'canRunNow should allow retry after failed enrichment',
    )
  })

  // ── Redis persistence ────────────────────────────────────

  it('a successful enrichment writes cooldown state to Redis', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Harry Potter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    const result = await runOrWait(tracked, async () => true, {type, storage})
    assert.strictEqual(result, true)

    const key = `enrichment:guard:${tracked.show.id}:${type}`
    const raw = storage.data.get(key)
    assert.ok(raw, `expected a cooldown record under ${key}`)
    const rec = JSON.parse(raw!) as {
      lastSuccessfulAt: string
      cooldownUntil: string
    }
    assert.ok(Number.isFinite(new Date(rec.lastSuccessfulAt).getTime()))
    assert.ok(
      new Date(rec.cooldownUntil).getTime() > Date.now(),
      'cooldownUntil should be in the future',
    )
  })

  it('a subsequent invocation reads the Redis cooldown and skips enrichment', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    await runOrWait(tracked, async () => true, {type, storage})

    // Simulate a fresh worker execution: clear in-memory state only.
    resetEnrichmentGuard()

    let providerCalls = 0
    const second = await runOrWait(
      tracked,
      async () => {
        providerCalls++
        return true
      },
      {type, storage},
    )
    assert.strictEqual(
      second,
      false,
      'persisted cooldown should skip enrichment',
    )
    assert.strictEqual(providerCalls, 0, 'provider must not be called')
  })

  it('the cooldown survives creation of a new EnrichmentGuard instance', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))

    const guard1 = new EnrichmentGuard(storage)
    const first = await guard1.runOrWait(tracked, async () => true)
    assert.strictEqual(first, true)

    // Fresh instance = fresh in-memory state (simulates a new execution).
    resetEnrichmentGuard()
    const guard2 = new EnrichmentGuard(storage)

    let providerCalls = 0
    const second = await guard2.runOrWait(tracked, async () => {
      providerCalls++
      return true
    })
    assert.strictEqual(second, false, 'cooldown must survive new instances')
    assert.strictEqual(providerCalls, 0)
  })

  it('different shows have independent persisted cooldowns', async () => {
    const storage = makeStorage()
    const dark = makeTracked(makeShow('Dark Matter'))
    const gent = makeTracked(makeShow('The Gentlemen'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    await Promise.all([
      runOrWait(dark, async () => true, {type, storage}),
      runOrWait(gent, async () => true, {type, storage}),
    ])
    resetEnrichmentGuard()

    // Both are cooling down — but only after their own success.
    let darkCalls = 0
    let gentCalls = 0
    const [rDark, rGent] = await Promise.all([
      runOrWait(
        dark,
        async () => {
          darkCalls++
          return true
        },
        {type, storage},
      ),
      runOrWait(
        gent,
        async () => {
          gentCalls++
          return true
        },
        {type, storage},
      ),
    ])
    assert.strictEqual(rDark, false)
    assert.strictEqual(rGent, false)
    assert.strictEqual(darkCalls, 0)
    assert.strictEqual(gentCalls, 0)

    // A third show is unaffected.
    const hp = makeTracked(makeShow('Harry Potter'))
    const rHp = await runOrWait(hp, async () => true, {type, storage})
    assert.strictEqual(rHp, true, 'untouched show can still enrich')
  })

  it('different enrichment types have independent cooldowns for one show', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))

    // SIMKL enrichment succeeds…
    await runOrWait(tracked, async () => true, {
      type: ENRICHMENT_TYPE.SIMKL_TV,
      storage,
    })
    resetEnrichmentGuard()

    // …but the weekly-slot (AnimeSchedule) enrichment for the same show must
    // still be allowed — the keys are scoped by type.
    let slotCalls = 0
    const slotResult = await runOrWait(
      tracked,
      async () => {
        slotCalls++
        return true
      },
      {type: ENRICHMENT_TYPE.WEEKLY_SLOT, storage},
    )
    assert.strictEqual(slotResult, true)
    assert.strictEqual(slotCalls, 1, 'different types enrich independently')

    // And the SIMKL cooldown is still active.
    const simklAgain = await runOrWait(tracked, async () => true, {
      type: ENRICHMENT_TYPE.SIMKL_TV,
      storage,
    })
    assert.strictEqual(simklAgain, false, 'SIMKL cooldown remains active')
  })

  it('weekly-slot enrichment is protected once successful', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Tunshi Xingkong'))
    const type = ENRICHMENT_TYPE.WEEKLY_SLOT

    await runOrWait(tracked, async () => true, {type, storage})
    resetEnrichmentGuard()

    let calls = 0
    const second = await runOrWait(
      tracked,
      async () => {
        calls++
        return true
      },
      {type, storage},
    )
    assert.strictEqual(second, false)
    assert.strictEqual(
      calls,
      0,
      'a fresh AnimeSchedule request must not start after a recent success',
    )
  })

  it('failed enrichment does not write a persisted cooldown', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    const first = await runOrWait(tracked, async () => false, {type, storage})
    assert.strictEqual(first, false)

    const key = `enrichment:guard:${tracked.show.id}:${type}`
    assert.strictEqual(
      storage.data.has(key),
      false,
      'failed enrichment must not write a cooldown',
    )

    // Retry is possible (nothing persisted, nothing in memory).
    let attempts = 0
    const second = await runOrWait(
      tracked,
      async () => {
        attempts++
        return true
      },
      {type, storage},
    )
    assert.strictEqual(second, true)
    assert.strictEqual(attempts, 1)
  })

  it('force refresh bypasses the persisted cooldown', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    await runOrWait(tracked, async () => true, {type, storage})
    resetEnrichmentGuard()

    let providerCalls = 0
    const forced = await runOrWait(
      tracked,
      async () => {
        providerCalls++
        return true
      },
      {type, storage, force: true},
    )
    assert.strictEqual(forced, true)
    assert.strictEqual(providerCalls, 1, 'force bypasses persisted cooldown')

    // The forced success refreshes the cooldown record.
    const key = `enrichment:guard:${tracked.show.id}:${type}`
    assert.ok(storage.data.has(key), 'forced success rewrites the cooldown')
  })

  it('a SIMKL 429 never creates a persistent cooldown', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    // Simulated 429: every attempt fails.
    await runOrWait(tracked, async () => false, {type, storage})
    const key = `enrichment:guard:${tracked.show.id}:${type}`
    assert.strictEqual(storage.data.has(key), false, 'no cooldown persisted')

    // After a fresh execution, the retry is still attempted — no loop guard
    // was tripped by the 429 itself.
    resetEnrichmentGuard()
    let attempts = 0
    const retry = await runOrWait(
      tracked,
      async () => {
        attempts++
        return false
      },
      {type, storage},
    )
    assert.strictEqual(retry, false)
    assert.strictEqual(attempts, 1, 'retry after 429 is attempted')
    assert.strictEqual(storage.data.has(key), false)
  })

  it('a failed weekly-slot refresh writes nothing (slot left to the caller)', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Tunshi Xingkong'))
    const type = ENRICHMENT_TYPE.WEEKLY_SLOT

    // A previous valid slot exists on the show (owned by the enrichment fn,
    // not the guard). The guard failing must not touch it.
    ;(tracked as {show: {weeklyAirSlot?: unknown}}).show.weeklyAirSlot = {
      weekday: 5,
      time: '12:00',
      timezone: 'Asia/Shanghai',
      lastValidatedAt: new Date().toISOString(),
    }

    const result = await runOrWait(tracked, async () => false, {type, storage})
    assert.strictEqual(result, false)

    const key = `enrichment:guard:${tracked.show.id}:${type}`
    assert.strictEqual(storage.data.has(key), false, 'no cooldown on failure')
    // The slot object is untouched by the guard.
    assert.ok(
      (tracked as {show: {weeklyAirSlot?: {weekday?: number}}}).show
        .weeklyAirSlot?.weekday === 5,
      'previous weekly slot must survive a failed refresh',
    )
  })

  it('two concurrent force calls still share one provider request', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    let providerCalls = 0
    const forceEnrich = () =>
      runOrWait(
        tracked,
        async () => {
          providerCalls++
          return true
        },
        {type, storage, force: true},
      )

    // Force must bypass the cooldown, but stacked forced calls must still
    // deduplicate through the in-flight promise — no duplicate requests.
    const results = await Promise.all([forceEnrich(), forceEnrich()])
    assert.deepStrictEqual(results, [true, true])
    assert.strictEqual(
      providerCalls,
      1,
      'concurrent force calls should share one provider request',
    )
    const key = `enrichment:guard:${tracked.show.id}:${type}`
    assert.ok(storage.data.has(key), 'forced success persisted the cooldown')
  })

  it('concurrent calls still deduplicate through the in-memory in-flight promise (with storage)', async () => {
    const storage = makeStorage()
    const tracked = makeTracked(makeShow('Dark Matter'))
    const type = ENRICHMENT_TYPE.SIMKL_TV

    let providerCalls = 0
    const enrich = () =>
      runOrWait(
        tracked,
        async () => {
          providerCalls++
          return true
        },
        {type, storage},
      )

    const results = await Promise.all([enrich(), enrich(), enrich()])
    assert.deepStrictEqual(results, [true, true, true])
    assert.strictEqual(providerCalls, 1, 'in-flight dedup still applies')
    // One cooldown record written by the single winner.
    const key = `enrichment:guard:${tracked.show.id}:${type}`
    assert.ok(storage.data.has(key))
  })
})
