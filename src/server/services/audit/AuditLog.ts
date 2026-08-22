/**
 * Audit log service — records moderator actions for accountability
 * and debugging. Stored in Redis hash maps.
 *
 * Key pattern:
 *   audit:{subreddit} — Hash of {ISO-timestamp -> JSON-encoded AuditEntry}
 *
 * Uses Redis HASH for ordered append (ISO timestamps sort lexicographically)
 * with manual eviction to enforce MAX_ENTRIES retention.
 * Max entries per subreddit: 1000 (roughly 2-3 months of moderate usage).
 */

import {redis} from '@devvit/web/server'

export type AuditAction =
  | 'track_show'
  | 'untrack_show'
  | 'delete_show'
  | 'update_settings'
  | 'update_show_settings'
  | 'post_now'
  | 'retry_post'
  | 'delete_post'
  | 'edit_post'
  | 'clear_failed'
  | 'sync_all'
  | 'sync_show'
  | 'export_data'
  | 'import_data'
  | 'set_complete'
  | 'delete_hub'
  | 'edit_hub'

export interface AuditEntry {
  timestamp: string
  action: AuditAction
  moderator?: string
  detail: string
  /** IDs of affected records (tracked show ID, post ID, etc.) */
  targetIds?: string[]
}

const MAX_ENTRIES = 1000

/** Append an entry to the audit log. */
export async function logAudit(
  subreddit: string,
  entry: Omit<AuditEntry, 'timestamp'>,
): Promise<void> {
  try {
    const full: AuditEntry = {
      ...entry,
      timestamp: new Date().toISOString(),
    }
    const key = `audit:${subreddit}`
    // Use timestamp as the hash field — lexicographic order = chronological order.
    // Append milliseconds to avoid collisions when multiple actions happen in the
    // same second (e.g. track + sync in rapid succession).
    const field = full.timestamp + '.' + String(Date.now() % 10000).padStart(4, '0')
    await redis.hSet(key, {[field]: JSON.stringify(full)})

    // Evict oldest entries if we exceed MAX_ENTRIES
    const allFields = await redis.hKeys(key)
    if (allFields.length > MAX_ENTRIES) {
      // hKeys are already sorted by timestamp (lexicographic) — remove the oldest
      const toRemove = allFields.slice(0, allFields.length - MAX_ENTRIES)
      await redis.hDel(key, toRemove)
    }
  } catch {
    // Best-effort — audit log failure must never block the main action
  }
}

/** Retrieve the most recent audit entries. */
export async function getAuditLog(
  subreddit: string,
  limit = 50,
): Promise<AuditEntry[]> {
  const key = `audit:${subreddit}`
  const all = await redis.hGetAll(key)
  // Sort by field name (ISO timestamp) descending — most recent first
  return Object.entries(all)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, limit)
    .map(([, v]) => JSON.parse(v) as AuditEntry)
}

/** Clear the audit log for a subreddit. */
export async function clearAuditLog(subreddit: string): Promise<void> {
  await redis.del(`audit:${subreddit}`)
}
