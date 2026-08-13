/**
 * Background job that runs periodically to process the scheduling queue.
 * This is the cron-like tick that drives the entire scheduling engine.
 *
 * Three periodic tasks:
 *   1. Schedule tick (every 15 min) — discover new episodes + execute due posts
 *   2. Sync tick (every 2 hours) — refresh episode metadata from providers
 *   3. Cleanup tick (every 2 hours) — archive old posts, remove orphans
 */
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import type {RedditPostService} from '../services/reddit/RedditPostService.ts'
import {ScheduleService} from '../services/schedule/ScheduleService.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {CleanupWorker} from '../workers/CleanupWorker.ts'
import {SyncWorker} from '../workers/SyncWorker.ts'

export class SchedulerJob {
  private storage: StorageService
  private scheduleService: ScheduleService
  private syncWorker: SyncWorker
  private cleanupWorker: CleanupWorker
  private tickInterval: ReturnType<typeof setInterval> | null = null
  private syncInterval: ReturnType<typeof setInterval> | null = null
  private cleanupInterval: ReturnType<typeof setInterval> | null = null

  /** Timestamp of the last successful sync, exposed for the dashboard. */
  lastSyncAt: Date | null = null
  /** Number of shows synced in the last sync run. */
  lastSyncCount: number = 0
  /** Error message from the last failed sync, if any. */
  lastSyncError: string | null = null

  constructor(storage: StorageService) {
    this.storage = storage
    this.scheduleService = new ScheduleService(storage)
    this.syncWorker = new SyncWorker(storage)
    this.cleanupWorker = new CleanupWorker(storage)
  }

  /** Connect the RedditPostService to enable actual posting. */
  connectRedditPostService(service: RedditPostService): void {
    this.scheduleService.setRedditPostService(service)
  }

  /**
   * Load currently active tracked shows from storage.
   * Called at the start of every tick so newly-tracked shows are picked up
   * without restarting the scheduler.
   */
  private async loadTrackedShows(): Promise<TrackedShow[]> {
    const ids = await this.storage.hkeys('tracked:all')
    if (ids.length === 0) return []
    const raw = await this.storage.mget(ids.map(id => `tracked:${id}`))
    return raw
      .filter((r): r is string => r !== null)
      .map(r => JSON.parse(r) as TrackedShow)
      .filter(t => t.isActive !== false)
  }

  /** Run a full provider sync for all tracked shows. */
  async runSync(): Promise<void> {
    const trackedShows = await this.loadTrackedShows()
    if (trackedShows.length === 0) {
      this.lastSyncAt = new Date()
      this.lastSyncCount = 0
      this.lastSyncError = null
      return
    }

    try {
      await this.syncWorker.syncTrackedShows(trackedShows)
      this.lastSyncAt = new Date()
      this.lastSyncCount = trackedShows.length
      this.lastSyncError = null
      console.log(
        `[Scheduler] Sync complete: ${trackedShows.length} shows refreshed`,
      )
    } catch (err) {
      this.lastSyncError = err instanceof Error ? err.message : String(err)
      console.error('[Scheduler] Sync failed:', err)
    }
  }

  /** Start the periodic scheduling loop. */
  async start(): Promise<void> {
    // ── Schedule tick (every 15 min) ────────────────────────
    const tickIntervalMs = 15 * 60 * 1000
    this.tickInterval = setInterval(async () => {
      try {
        const trackedShows = await this.loadTrackedShows()
        const result =
          await this.scheduleService.processScheduleTick(trackedShows)
        console.log(
          `[Scheduler] Tick: ${result.discovered} discovered, ${result.scheduled} scheduled, ${result.posted} posted (pid=${process.pid})`,
        )
      } catch (err) {
        console.error('[Scheduler] Tick failed:', err)
      }
    }, tickIntervalMs)

    // ── Sync tick (every 2 hours) ───────────────────────────
    const syncIntervalMs = 2 * 60 * 60 * 1000
    this.syncInterval = setInterval(async () => {
      await this.runSync()
    }, syncIntervalMs)

    // ── Cleanup tick (every 2 hours, offset by 30 min) ──────
    const cleanupIntervalMs = 5 * 60 * 1000
    this.cleanupInterval = setInterval(async () => {
      try {
        const result = await this.cleanupWorker.runAll()
        console.log(
          `[Scheduler] Cleanup: ${result.archived} archived, ${result.cleaned} cleaned, ${result.orphanedPosts} orphaned posts cancelled, ${result.orphanedEpisodes} orphaned episodes removed`,
        )
      } catch (err) {
        console.error('[Scheduler] Cleanup failed:', err)
      }
    }, cleanupIntervalMs)

    // ── Initial runs ────────────────────────────────────────
    // Run initial schedule tick immediately
    try {
      const trackedShows = await this.loadTrackedShows()
      const initialResult =
        await this.scheduleService.processScheduleTick(trackedShows)
      console.log(
        `[Scheduler] Initial tick: ${initialResult.discovered} discovered, ${initialResult.scheduled} scheduled, ${initialResult.posted} posted (pid=${process.pid})`,
      )
    } catch (err) {
      console.error('[Scheduler] Initial tick failed:', err)
    }

    // Run initial sync after a short delay (let the tick finish first)
    setTimeout(async () => {
      await this.runSync()
    }, 30_000)
  }

  /** Stop the scheduling loop (for cleanup). */
  async stop(): Promise<void> {
    if (this.tickInterval) {
      clearInterval(this.tickInterval)
      this.tickInterval = null
    }
    if (this.syncInterval) {
      clearInterval(this.syncInterval)
      this.syncInterval = null
    }
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval)
      this.cleanupInterval = null
    }
  }
}
