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
    const timestamp = Date.now().toString(36)
    const random = Math.random().toString(36).slice(2, 8)
    return `${timestamp}-${random}`
  }
}
