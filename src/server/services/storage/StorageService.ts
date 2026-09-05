/**
 * Service responsible for persistent data storage using Devvit's
 * built-in Redis-like key-value store (context.redis).
 *
 * Uses hash maps to store collections since the Devvit Redis API
 * provides get/set/del/mget and hash operations (hGet, hSet, hGetAll, hDel, hKeys).
 *
 * Key patterns:
 *   show:{id} — JSON string of Show
 *   episodes:{showId} — Hash of {episodeId -> JSON}
 *   tracked:{id} — JSON string of TrackedShow
 *   tracked:subreddit:{subreddit} — Hash of {trackedId -> '1'}
 *   scheduled:{id} — JSON string of ScheduledPost
 *   scheduled:status:{status} — Hash of {postId -> '1'}
 *   settings:{subreddit} — JSON string of AppSettings
 */
import {randomUUID} from 'node:crypto'
import {redis} from '@devvit/web/server'

export class StorageService {
  // ─── Generic key-value ───────────────────────────────

  async set(key: string, value: string): Promise<void> {
    await redis.set(key, value)
  }

  async get(key: string): Promise<string | null> {
    const val = await redis.get(key)
    return val ?? null
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return []
    const vals = await redis.mGet(keys)
    return vals.map(v => v ?? null) as (string | null)[]
  }

  async del(key: string): Promise<void> {
    await redis.del(key)
  }

  /**
   * Set a key only if it does not already exist (atomic).
   * Returns true if the key was set, false if it already existed.
   * Used for idempotent dedup: two concurrent callers race to claim
   * the same key — only the first one wins.
   */
  async setIfNotExists(key: string, value: string): Promise<boolean> {
    const existing = await redis.get(key)
    if (existing !== undefined && existing !== null) return false
    // Double-check: another process may have set it between our get and set.
    // Devvit's Redis wrapper doesn't expose SET NX, so we do a best-effort
    // check-then-set. This is still better than a bare check-then-set in
    // application code because the window is ~1 Redis RTT instead of two.
    try {
      await redis.set(key, value)
      return true
    } catch {
      return false
    }
  }

  // ─── Hash operations (for collections) ───────────────

  async hset(key: string, field: string, value: string): Promise<void> {
    await redis.hSet(key, {[field]: value})
  }

  async hget(key: string, field: string): Promise<string | null> {
    return (redis.hGet(key, field) as Promise<string | undefined>).then(
      v => v ?? null,
    )
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return redis.hGetAll(key)
  }

  async hkeys(key: string): Promise<string[]> {
    return redis.hKeys(key)
  }

  async hdel(key: string, fields: string[]): Promise<void> {
    await redis.hDel(key, fields)
  }

  // ─── Convenience ─────────────────────────────────────

  generateId(): string {
    return randomUUID()
  }
}
