/** Per-show enrichment guard.
 *
 * Prevents the same show from being enriched multiple times in a short window,
 * and deduplicates concurrent enrichment calls for the same show within a single
 * process (Devvit apps are single-process).
 *
 * The successful-enrichment cooldown is persisted in Redis under
 * `enrichment:guard:{showId}:{type}` so it survives separate worker executions
 * and scheduler invocations. The in-flight promise dedup intentionally stays
 * in memory: it only needs to cover concurrent calls inside one process.
 *
 * Layers (outside → inside):
 *   1. Enrichment cooldown (this guard) — Redis + in-memory; skip if recently
 *      enriched successfully
 *   2. Calendar cache (CalendarResolver) — skip if calendar unchanged
 *   3. Provider request
 *   4. Global SIMKL rate limiter (trackSimklRequest) — shared across all SIMKL ops
 *   5. SIMKL API
 *
 * The cooldown is set ONLY on successful enrichment (the enrichment function
 * returned true). Failed enrichment does NOT write or extend the cooldown, so a
 * later retry remains possible.
 *
 * Cooldowns are scoped by enrichment type (SIMKL TV / weekly air slot / AniList
 * links) as well as by show: a SIMKL success must not block an AnimeSchedule
 * slot refresh for the same show, and vice versa.
 *
 * Redis failure behavior (fail closed): if the cooldown lookup itself errors,
 * the guard conservatively skips enrichment for that cycle rather than risking
 * an unbounded provider retry loop, but it never throws — the scheduler keeps
 * running. A failed cooldown *write* after a successful enrichment only logs a
 * warning; the in-memory cooldown still protects the current process, and the
 * next execution will retry enrichment (safe, no poison).
 *
 * Note: Redis persistence prevents *repeated* enrichment after a success across
 * executions; it is NOT a distributed lock. Two executions that start
 * simultaneously may both enrich once. Devvit is single-process, so this is not
 * a practical concern here.
 */

// ── Config ──────────────────────────────────────────────────

/** Default enrichment cooldown for active shows. 6 hours. */
const DEFAULT_COOLDOWN_MS = 6 * 3600_000

/** Cooldown for completed/all-aired shows. 24 hours — the calendar is frozen. */
const COMPLETED_COOLDOWN_MS = 24 * 3600_000

/** Redis key prefix. Matches the project's `prefix:{id}` convention
 * (calendar:, show:, tracked:, scheduled:, settings:). */
export const ENRICHMENT_GUARD_KEY_PREFIX = 'enrichment:guard:'

/** Built-in enrichment types, so one provider's success never blocks another. */
export const ENRICHMENT_TYPE = {
  SIMKL_TV: 'simkl-tv',
  WEEKLY_SLOT: 'weekly-slot',
  ANILIST_LINKS: 'anilist-links',
} as const

export type EnrichmentType =
  | (typeof ENRICHMENT_TYPE)[keyof typeof ENRICHMENT_TYPE]
  | string

// ── State ───────────────────────────────────────────────────

/** Map<enrichmentKey, cooldownUntilMs> — in-memory mirror of recently
 * successful enrichments in this process (also the fallback when no Redis
 * storage is supplied, e.g. in unit tests). */
const enrichmentCooldowns = new Map<string, number>()

/** Map<enrichmentKey, Promise<boolean>> — in-flight enrichment for the same
 * show+type within this process. */
const inflight = new Map<string, Promise<boolean>>()

// ── Public API ──────────────────────────────────────────────

/** The parts of a tracked show the guard keys on. Enrichment functions
 * receive the full tracked show; the guard itself only needs the show id
 * (for dedup/cooldown keys) and the completion flag (for cooldown length). */
export interface EnrichmentTarget {
  show: {id: string}
  isComplete?: boolean
}

/** Minimal storage surface the guard needs. StorageService conforms
 * structurally — no new Redis abstraction is introduced. */
export interface EnrichmentStorage {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
}

/** Configuration passed by the caller. */
export interface EnrichmentGuardConfig {
  /** Cooldown for active shows. Defaults to 6 hours. */
  enrichmentCooldownMs?: number
  /** Cooldown for completed shows. Defaults to 24 hours. */
  completedCooldownMs?: number
}

/** Cooldown record persisted under `enrichment:guard:{showId}:{type}`. */
interface CooldownRecord {
  lastSuccessfulAt: string
  cooldownUntil: string
}

/** Deterministic per-show + per-type key. */
function cacheKey(showId: string, type: string): string {
  return `${ENRICHMENT_GUARD_KEY_PREFIX}${showId}:${type}`
}

/**
 * Run enrichment for a show, guarded by cooldown + in-flight dedup.
 *
 * If another call is already enriching the same show+type, this returns that
 * promise (shares the result). If the show+type was recently enriched
 * successfully (Redis or in-memory), returns false without calling the
 * provider. On success the cooldown is persisted to Redis (when `storage` is
 * provided) so later executions also skip.
 *
 * @param trackedShow - the show to enrich
 * @param enrichFn - the actual enrichment function (calls providers)
 * @param opts.force - bypass the cooldown only; still joins an in-flight
 *   run for the same show+type (manual "Sync Now")
 * @param opts.type - enrichment type scope; defaults to 'enrich'
 * @param opts.storage - Redis storage; when omitted, cooldown is in-memory only
 * @returns true if enrichment ran and changed the show, false if skipped or no change
 */
export async function runOrWait(
  trackedShow: EnrichmentTarget,
  enrichFn: () => Promise<boolean>,
  opts?: {
    force?: boolean
    config?: EnrichmentGuardConfig
    type?: string
    storage?: EnrichmentStorage
  },
): Promise<boolean> {
  const show = trackedShow.show
  const showId = show.id
  const isComplete = trackedShow.isComplete ?? false
  const cfg = opts?.config ?? {}
  const type = opts?.type ?? 'enrich'
  const storage = opts?.storage
  const key = cacheKey(showId, type)

  const cooldownMs = isComplete
    ? (cfg.completedCooldownMs ?? COMPLETED_COOLDOWN_MS)
    : (cfg.enrichmentCooldownMs ?? DEFAULT_COOLDOWN_MS)

  // In-flight dedup: if another call is already enriching, wait for it.
  // The claim happens synchronously (before any await) so calls stacked in
  // the same tick — e.g. Promise.all([enrich(), enrich(), enrich()]) — all
  // see it and share a single provider request. Applies to forced calls too:
  // force bypasses the COOLDOWN, but should never duplicate a provider
  // request that is already running for this show+type.
  const existing = inflight.get(key)
  if (existing) {
    return existing
  }

  // Force refresh: bypass the cooldown check (used by manual "Sync Now").
  if (opts?.force) {
    return runUncoordinated(key, enrichFn, cooldownMs, storage, false)
  }

  return runUncoordinated(key, enrichFn, cooldownMs, storage, true)
}

/** Check whether enrichment can run now (no active cooldown). */
export async function canRunNow(
  trackedShow: EnrichmentTarget,
  opts?: {type?: string; storage?: EnrichmentStorage},
): Promise<boolean> {
  const showId = trackedShow.show.id
  const type = opts?.type ?? 'enrich'
  return !(await isCoolingDown(cacheKey(showId, type), opts?.storage))
}

/** Class wrapper that binds a storage instance, so callers can construct a
 * guard once and reuse it. Cooldowns are shared through Redis, so a new
 * instance (or execution) still respects a previously persisted cooldown. */
export class EnrichmentGuard {
  private storage?: EnrichmentStorage

  constructor(storage?: EnrichmentStorage) {
    this.storage = storage
  }

  async runOrWait(
    trackedShow: EnrichmentTarget,
    enrichFn: () => Promise<boolean>,
    opts?: {
      force?: boolean
      config?: EnrichmentGuardConfig
      type?: string
      storage?: EnrichmentStorage
    },
  ): Promise<boolean> {
    return runOrWait(trackedShow, enrichFn, {
      ...opts,
      storage: opts?.storage ?? this.storage,
    })
  }

  async canRunNow(
    trackedShow: EnrichmentTarget,
    opts?: {type?: string; storage?: EnrichmentStorage},
  ): Promise<boolean> {
    return canRunNow(trackedShow, {
      ...opts,
      storage: opts?.storage ?? this.storage,
    })
  }
}

/** Test-only: clear in-process state (in-flight promises + in-memory
 * cooldowns) to simulate a fresh worker execution. Redis state is untouched. */
export function resetEnrichmentGuard(): void {
  inflight.clear()
  enrichmentCooldowns.clear()
}

// ── Internal ────────────────────────────────────────────────

/**
 * Determine whether enrichment for a key is currently cooling down.
 * Checks Redis first (survives executions), then the in-memory mirror.
 * Fail closed on Redis read errors: treat as cooling down rather than risk
 * hammering a rate-limited provider, but never throw.
 */
async function isCoolingDown(
  key: string,
  storage?: EnrichmentStorage,
): Promise<boolean> {
  if (storage) {
    try {
      const raw = await storage.get(key)
      if (raw) {
        try {
          const rec = JSON.parse(raw) as Partial<CooldownRecord>
          const until = rec.cooldownUntil
            ? new Date(rec.cooldownUntil).getTime()
            : Number.NaN
          if (Number.isFinite(until) && Date.now() < until) return true
        } catch {
          // Corrupt record — treat as absent and allow enrichment.
        }
      }
    } catch (err) {
      console.warn(
        `[EnrichmentGuard] Redis cooldown read failed for ${key} — ` +
          `failing closed, skipping enrichment this cycle ` +
          `(${err instanceof Error ? err.message : String(err)})`,
      )
      return true
    }
  }

  // In-memory mirror (same process). Also the full cooldown source when no
  // storage is supplied.
  const until = enrichmentCooldowns.get(key)
  return !!(until && Date.now() < until)
}

/** Run enrichment and manage the in-flight promise + cooldown on success.
 *
 * The in-flight claim is registered synchronously before any await so that
 * concurrent callers racing into `runOrWait` share this exact promise. The
 * cooldown check happens inside the runner (Redis first, then the in-memory
 * mirror) so the two behaviors stay consistent under concurrency.
 */
async function runUncoordinated(
  key: string,
  enrichFn: () => Promise<boolean>,
  cooldownMs: number,
  storage?: EnrichmentStorage,
  checkCooldown = true,
): Promise<boolean> {
  const promise = (async (): Promise<boolean> => {
    // Cooldown: skip if a recent enrichment succeeded. Checked only when the
    // caller did not force a refresh. Fail closed on Redis read errors — see
    // isCoolingDown.
    if (checkCooldown && (await isCoolingDown(key, storage))) {
      return false
    }
    return enrichFn()
  })()
  inflight.set(key, promise)

  try {
    const result = await promise
    // Set cooldown ONLY on success — failed enrichment doesn't poison the
    // cooldown, so a later retry is still possible.
    if (result) {
      const now = Date.now()
      const until = now + cooldownMs
      enrichmentCooldowns.set(key, until)
      if (storage) {
        const record: CooldownRecord = {
          lastSuccessfulAt: new Date(now).toISOString(),
          cooldownUntil: new Date(until).toISOString(),
        }
        try {
          await storage.set(key, JSON.stringify(record))
        } catch (err) {
          console.warn(
            `[EnrichmentGuard] Redis cooldown write failed for ${key} — ` +
              `in-memory cooldown still active for this process ` +
              `(${err instanceof Error ? err.message : String(err)})`,
          )
        }
      }
    }
    return result
  } finally {
    inflight.delete(key)
  }
}
