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
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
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
      await this.logNextCountdowns()
    } catch (err) {
      this.lastSyncError = err instanceof Error ? err.message : String(err)
      console.error('[Scheduler] Sync failed:', err)
    }
  }

  /** Log each tracked show's next countdown so results are visible in the
   * playtest logs without opening the webview. */
  private async logNextCountdowns(): Promise<void> {
    try {
      const trackedShows = await this.loadTrackedShows()
      const repo = new EpisodeRepository(this.storage)
      for (const tracked of trackedShows) {
        const next = await repo.getNextEpisode(tracked.show.id)
        if (!next) continue
        const tz = tracked.show.timezone ?? 'UTC'
        // airDate may be a plain "YYYY-MM-DD" OR a full ISO instant (SIMKL
        // placeholder e.g. "2026-08-17T00:00:00+09:00") — handle both.
        const displayInstant = next.airDateTimeUtc
          ? next.airDateTimeUtc
          : next.airDate.includes('T')
            ? next.airDate
            : `${next.airDate}T${next.airTime ?? '00:00'}`
        let display: string
        try {
          display = new Date(displayInstant).toLocaleString('en-US', {
            timeZone: tz,
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })
        } catch {
          display = `${next.airDate} ${next.airTime ?? ''}`
        }
        console.log(
          `[Countdown] "${tracked.show.title}" S${next.seasonNumber}E${next.episodeNumber} ` +
            `airDateTimeUtc=${next.airDateTimeUtc ?? 'n/a'} (${display} ${tz}) ` +
            `isAired=${next.isAired}` +
            (next.airDateTimeUtc ? '' : ' [no air time — placeholder date]'),
        )
      }
    } catch (err) {
      console.error('[Countdown] logNextCountdowns failed:', err)
    }
  }

    /**
   * Run a single schedule tick: load tracked shows, discover new episodes,
   * schedule due posts, and post anything that's ready.
   *
   * This is the reusable core invoked by both the setInterval loop and the
   * Devvit Scheduler cron endpoint (/internal/scheduler/episode-tick).
   */
  async runScheduleTick(): Promise<string> {
    const trackedShows = await this.loadTrackedShows()
    const result =
      await this.scheduleService.processScheduleTick(trackedShows)
    const msg =
      `[Scheduler] Tick: ${result.discovered} discovered, ` +
      `${result.scheduled} scheduled, ${result.posted} posted (pid=${process.pid})`
    console.log(msg)
    return msg
  }

  /** Start the periodic scheduling loop. */
  async start(): Promise<void> {
    // ── Schedule tick (every 15 min) ────────────────────────
    // Also runs lightweight dedup (episode posts + mod-removed cleanup)
    // every tick so duplicates are caught within minutes, not hours.
    const tickIntervalMs = 15 * 60 * 1000
    this.tickInterval = setInterval(async () => {
      try {
        await this.runScheduleTick()
        // Lightweight dedup on every tick — catches duplicates fast.
        // Only runs the cheap checks (DB-level grouping + Reddit post
        // existence), not the heavy archive/orphan/cleanup tasks.
        try {
          const dedupResult = await this.cleanupWorker.runDedup()
          if (dedupResult.dedupedPosts > 0 || dedupResult.removedPosts > 0) {
            console.log(
              `[Scheduler] Dedup: ${dedupResult.dedupedPosts} duplicate posts cleaned, ${dedupResult.removedPosts} mod-removed posts cleaned`,
            )
          }
        } catch (err) {
          console.error('[Scheduler] Dedup failed:', err)
        }
      } catch (err) {
        console.error('[Scheduler] Tick failed:', err)
      }
    }, tickIntervalMs)

    // ── Sync tick (every 2 hours) ───────────────────────────
    const syncIntervalMs = 2 * 60 * 60 * 1000
    this.syncInterval = setInterval(async () => {
      await this.runSync()
    }, syncIntervalMs)

    // ── Cleanup tick (every 2 hours) ──────────────────────
    // Heavy maintenance: archive old posts, remove orphans, expire stale
    // scheduled posts, verify hub references. Runs less frequently.
    const cleanupIntervalMs = 2 * 60 * 60 * 1000
    this.cleanupInterval = setInterval(async () => {
      try {
        const result = await this.cleanupWorker.runAll()
        console.log(
          `[Scheduler] Cleanup: ${result.archived} archived, ${result.cleaned} cleaned, ${result.orphanedPosts} orphaned posts cancelled, ${result.orphanedEpisodes} orphaned episodes removed, ${result.expired} stale posts expired, ${result.dedupedPosts} duplicate posts cancelled, ${result.hubsCleared} stale hubs cleared, ${result.removedPosts} mod-removed posts cleaned`,
        )
      } catch (err) {
        console.error('[Scheduler] Cleanup failed:', err)
      }
    }, cleanupIntervalMs)

    // ── Initial runs ────────────────────────────────────────
    // Fire-and-forget the initial tick so API requests are never blocked on
    // provider calls (AnimeSchedule searches can take seconds, or 500). The
    // background intervals above keep running regardless.
    console.log(
      '[Scheduler] Started in background — initial tick runs async so requests are not blocked on provider calls',
    )
    setTimeout(async () => {
      try {
        await this.runScheduleTick()
        await this.logNextCountdowns()
      } catch (err) {
        console.error('[Scheduler] Initial tick failed:', err)
      }
    }, 0)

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
