/**
 * Reddit API health checker.
 * Periodically pings the Reddit API to detect outages and surfaces
 * the status on the dashboard so moderators know if posting failures
 * are due to their config or a Reddit-wide issue.
 */

import {redis} from '@devvit/web/server'

interface HealthState {
  lastCheckAt: string | null
  isHealthy: boolean
  lastError: string | null
  consecutiveFailures: number
}

const STORAGE_KEY = 'reddit:health'

/** Load persisted health state. */
async function loadState(): Promise<HealthState> {
  const raw = await redis.get(STORAGE_KEY)
  if (raw) return JSON.parse(raw) as HealthState
  return {
    lastCheckAt: null,
    isHealthy: true,
    lastError: null,
    consecutiveFailures: 0,
  }
}

/** Save health state. */
async function saveState(state: HealthState): Promise<void> {
  await redis.set(STORAGE_KEY, JSON.stringify(state))
}

/**
 * Record a successful Reddit API call (any write). Called after every
 * successful post/comment/sticky operation.
 */
export async function recordSuccess(): Promise<void> {
  try {
    const state = await loadState()
    state.lastCheckAt = new Date().toISOString()
    state.isHealthy = true
    state.lastError = null
    state.consecutiveFailures = 0
    await saveState(state)
  } catch {
    // Devvit context unavailable (tests, early init) — best-effort only
  }
}

/**
 * Record a failed Reddit API call. If consecutive failures exceed
 * the threshold, mark Reddit as unhealthy.
 */
export async function recordFailure(error: string): Promise<void> {
  try {
    const state = await loadState()
    state.lastCheckAt = new Date().toISOString()
    state.lastError = error
    state.consecutiveFailures++
    // After 3 consecutive failures, mark as unhealthy
    if (state.consecutiveFailures >= 3) {
      state.isHealthy = false
    }
    await saveState(state)
  } catch {
    // Devvit context unavailable (tests, early init) — best-effort only
  }
}

/**
 * Get the current Reddit health state for the dashboard.
 */
export async function getRedditHealth(): Promise<{
  isHealthy: boolean
  lastCheckAt: string | null
  lastError: string | null
  consecutiveFailures: number
}> {
  try {
    const state = await loadState()
    return {
      isHealthy: state.isHealthy,
      lastCheckAt: state.lastCheckAt,
      lastError: state.lastError,
      consecutiveFailures: state.consecutiveFailures,
    }
  } catch {
    return {
      isHealthy: true,
      lastCheckAt: null,
      lastError: null,
      consecutiveFailures: 0,
    }
  }
}
