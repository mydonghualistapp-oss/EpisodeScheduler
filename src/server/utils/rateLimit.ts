/**
 * In-memory sliding window rate limiter.
 * Uses a per-key sliding window counter to throttle API requests.
 *
 * Enough for a single-server Devvit app — no Redis needed.
 */

interface WindowEntry {
  timestamps: number[]
}

const buckets = new Map<string, WindowEntry>()

/** Prune timestamps older than the window. */
function prune(entry: WindowEntry, windowMs: number): void {
  const cutoff = Date.now() - windowMs
  entry.timestamps = entry.timestamps.filter(t => t > cutoff)
}

/**
 * Check whether a request is allowed under the rate limit.
 *
 * @param key       Unique identifier (e.g. endpoint + IP or mod username)
 * @param limit     Max requests per window
 * @param windowMs  Window duration in milliseconds
 * @returns         `{ allowed, retryAfterMs }` — if denied, `retryAfterMs`
 *                  tells the caller when to retry.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): {allowed: boolean; retryAfterMs: number} {
  let entry = buckets.get(key)
  if (!entry) {
    entry = {timestamps: []}
    buckets.set(key, entry)
  }

  prune(entry, windowMs)

  if (entry.timestamps.length >= limit) {
    const oldest = entry.timestamps[0]!
    const retryAfterMs = oldest + windowMs - Date.now()
    return {allowed: false, retryAfterMs: Math.max(0, retryAfterMs)}
  }

  entry.timestamps.push(Date.now())
  return {allowed: true, retryAfterMs: 0}
}

/**
 * Create an Express-like middleware that enforces rate limiting.
 * Returns 429 with Retry-After header when the limit is exceeded.
 */
export function rateLimitMiddleware(opts: {
  /** Max requests per window. Default: 30 */
  limit?: number
  /** Window in seconds. Default: 60 */
  windowSeconds?: number
  /** Human-readable name for logs. */
  name?: string
}): (
  reqUrl: string,
  reqHeaders: Record<string, string | string[] | undefined>,
) => {allowed: boolean; retryAfterMs: number} {
  const limit = opts.limit ?? 30
  const windowMs = (opts.windowSeconds ?? 60) * 1_000
  const name = opts.name ?? 'api'

  return (
    reqUrl: string,
    reqHeaders: Record<string, string | string[] | undefined>,
  ) => {
    // Rate limit by endpoint path prefix (not full URL to avoid query param exhaustion)
    const path = reqUrl.split('?')[0] ?? ''
    // Use a combination of path and a rough client identifier
    const forwarded = reqHeaders['x-forwarded-for']
    const ip =
      typeof forwarded === 'string'
        ? (forwarded.split(',')[0]?.trim() ?? 'unknown')
        : 'unknown'
    const key = `${name}:${path}:${ip}`

    const result = checkRateLimit(key, limit, windowMs)
    if (!result.allowed) {
      console.warn(
        `[rate-limit] ${name} blocked ${path} from ${ip} (retry in ${Math.ceil(result.retryAfterMs / 1000)}s)`,
      )
    }
    return result
  }
}
