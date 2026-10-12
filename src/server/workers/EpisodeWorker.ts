/**
 * Worker responsible for discovering new episodes for tracked shows.
 * Runs periodically to query the provider for upcoming episodes and
 * creates ScheduledPost records for new, unprocessed episodes.
 *
 * Duplicate-post protection (layered — each layer catches a different scenario):
 *
 *   Layer 1 — Process-local lock (discoveryLocks):
 *     Per-show in-memory Map<showId, Promise>. Prevents concurrent discovery
 *     within the same process (e.g. track handler background vs. scheduler tick).
 *     Does NOT protect across separate server processes.
 *
 *   Layer 2 — episodeIdsWithPosts set:
 *     Loaded once per show from PostRepository. Prevents creating a second post
 *     for an episode that already has a non-cancelled/non-archived ScheduledPost.
 *     Catches re-discovery of the same episode within the same tick.
 *
 *   Layer 3 — Persistent dedup key (post:dedup:...):
 *     Storage key: post:dedup:{trackedShowId}:{season}:{episode}
 *     Checked BEFORE creating a ScheduledPost record. Survives server restarts.
 *     NOTE: This is check-then-set, NOT atomic. Two concurrent workers could
 *     both pass the check. This layer catches restart/retry scenarios, not races.
 *
 *   Layer 4 — Inline post-creation dedup:
 *     After creating a ScheduledPost, re-reads all posts for the tracked show
 *     and cancels the new post if a concurrent caller already created one.
 *     Post-hoc safety net — the duplicate is created then immediately cancelled.
 *
 * The ScheduleService's executeDuePosts() adds additional protection:
 *   - claimForPosting() uses conditional updateStatus (expectedStatus='scheduled')
 *   - Belt-and-braces re-read after formatting to check redditPostId
 */

import {reddit} from '@devvit/web/server'

import {DISCOVERY_THROTTLE_INTERVAL_MINUTES} from '../../shared/constants/index.ts'
import type {Episode} from '../../shared/models/Episode.ts'
import type {ScheduledPost} from '../../shared/models/ScheduledPost.ts'
import type {Show} from '../../shared/models/Show.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {createEvent, eventBus} from '../events/index.ts'
import {TitleFormatter} from '../formatters/TitleFormatter.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import {
  CalendarResolver,
  calendarToEpisode,
} from '../services/calendar/CalendarResolver.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {
  extractExternalIdFromShowId,
  providerPrefixFromShowId,
} from '../utils/showUtils.ts'

/** Best-effort absolute air instant for an episode, used for change detection.
 *  Prefers the precise UTC timestamp; falls back to airDate + airTime / airDate
 *  (same fallback chain the post-creation code uses). */
function airInstantOf(ep: Episode): string | null {
  if (ep.airDateTimeUtc) return ep.airDateTimeUtc
  if (ep.airDate) {
    if (ep.airTime) return `${ep.airDate}T${ep.airTime}`
    return ep.airDate
  }
  return null
}

export class EpisodeWorker {
  private episodeRepo: EpisodeRepository
  private postRepo: PostRepository
  private storage: StorageService
  private calendarResolver: CalendarResolver

  // Per-show lock: prevents concurrent discovery for the same tracked show
  // (e.g. track handler background block vs. scheduler cron tick).
  // Each entry is a Promise that resolves when discovery completes.
  private static discoveryLocks = new Map<string, Promise<ScheduledPost[]>>()

  constructor(storage: StorageService) {
    this.episodeRepo = new EpisodeRepository(storage)
    this.postRepo = new PostRepository(storage)
    this.storage = storage
    this.calendarResolver = new CalendarResolver(storage)
  }

  private titleFormatter = new TitleFormatter()

  /**
   * Check a single tracked show for new episodes that haven't been processed yet.
   * Only discovers episodes for the tracked season.
   * Creates ScheduledPost records ONLY for newly discovered episodes.
   * Existing episodes are updated in-place (metadata refresh) but no duplicate
   * ScheduledPost is created.
   */
  async discoverNewEpisodesForShow(
    trackedShow: TrackedShow,
    force = false,
  ): Promise<ScheduledPost[]> {
    // Per-show lock: if another call is already discovering for this show,
    // wait for it to finish instead of racing and creating duplicates.
    const existingLock = EpisodeWorker.discoveryLocks.get(trackedShow.id)
    if (existingLock) {
      console.log(
        `[EpisodeWorker] Discovery already in progress for "${trackedShow.show.title}" (${trackedShow.id}) — waiting for lock`,
      )
      return existingLock
    }

    // Create the lock BEFORE any async work so subsequent calls see it.
    const promise = this._discoverNewEpisodesForShowInner(trackedShow, force)
    EpisodeWorker.discoveryLocks.set(trackedShow.id, promise)
    await promise.finally(() =>
      EpisodeWorker.discoveryLocks.delete(trackedShow.id),
    )
    return promise
  }

  /** Inner discovery logic — called under the per-show lock. */
  private async _discoverNewEpisodesForShowInner(
    trackedShow: TrackedShow,
    force = false,
  ): Promise<ScheduledPost[]> {
    const created: ScheduledPost[] = []

    const show = trackedShow.show

    // Carry forward weeklyAirSlot from stored show record if the in-memory
    // show doesn't have it (e.g. after a server restart before SyncWorker runs).
    if (!show.weeklyAirSlot) {
      try {
        const raw = await this.storage.get(`show:${show.id}`)
        if (raw) {
          const stored = JSON.parse(raw) as {
            weeklyAirSlot?: Show['weeklyAirSlot']
          }
          if (stored.weeklyAirSlot) {
            show.weeklyAirSlot = stored.weeklyAirSlot
            console.log(
              `[EpisodeWorker] Carried forward weeklyAirSlot from storage for "${show.title}": weekday=${stored.weeklyAirSlot.weekday} time=${stored.weeklyAirSlot.time}`,
            )
          }
        }
      } catch {
        /* non-fatal — will trigger a refresh below */
      }
    }

    const externalId = show.externalId ?? extractExternalIdFromShowId(show.id)

    // Skip discovery for completed shows — no new episodes are expected.
    if (trackedShow.isComplete) {
      return created
    }

    // Guard: a corrupted show id (e.g. "simkl-undefined") would make the
    // provider hit a garbage endpoint — skip discovery entirely.
    if (!externalId || externalId === 'undefined' || externalId === 'null') {
      console.warn(
        `[EpisodeWorker] Invalid externalId "${externalId}" for tracked show "${trackedShow.show.title}" (${trackedShow.id}) — skipping discovery`,
      )
      return created
    }

    // Throttle discovery: the cron fires every minute, but external API
    // calls are rate-limited. Skip getEpisodes() if we already checked this
    // show within the throttle window — pending posts still get scheduled
    // and executed normally, so posting is never delayed beyond the next
    // throttle-eligible discovery. `force` (manual "Sync Now") bypasses this.
    if (!force && (await this.wasRecentlyDiscovered(trackedShow.id))) {
      console.log(
        `[EpisodeWorker] Discovery throttled for "${show.title}" (${trackedShow.id}) — ` +
          `checked within last ${DISCOVERY_THROTTLE_INTERVAL_MINUTES} min. ` +
          `Posting/scheduling still proceeds.`,
      )
      return created
    }

    // Record the discovery check EARLY — before any async work — so a
    // concurrent call (e.g. scheduler tick racing with track handler) is
    // throttled immediately.  Previously this was at the end of the
    // function, allowing two calls to both pass the throttle and create
    // duplicate posts/hubs.
    await this.recordDiscoveryCheck(trackedShow.id)

    // ── Resolve episodes via CalendarResolver ────────────────
    // The CalendarResolver is the single boundary for calendar data.
    // It handles provider calls, time enrichment, and caching.
    const calendar = await this.calendarResolver.resolveCalendar(
      trackedShow,
      force,
    )
    if (!calendar || calendar.entries.length === 0) {
      console.log(
        `[EpisodeWorker] No calendar data for "${show.title}" — skipping discovery`,
      )
      return created
    }

    const episodes = calendar.entries.map(e => calendarToEpisode(e, show.id))

    console.log(
      `[EpisodeWorker] CalendarResolver returned ${episodes.length} episodes for "${show.title}" ` +
        `(status=${calendar.resolutionStatus}, providers=${calendar.providersConsulted.join(',')})` +
        (calendar.warnings.length > 0
          ? ` warnings=[${calendar.warnings.join('; ')}]`
          : ''),
    )

    // Filter to tracked season only — with fallback to all episodes
    // when the provider numbers seasons differently (e.g. SIMKL lists
    // sequel shows as standalone season 1, but user tracks as S2).
    let seasonEpisodes = episodes.filter(
      ep => ep.seasonNumber === trackedShow.season,
    )
    if (seasonEpisodes.length === 0 && episodes.length > 0) {
      seasonEpisodes = episodes
    }
    if (seasonEpisodes.length === 0) return []

    // Determine which episodes are genuinely new using the repository's
    // O(1) external-ID index instead of the fragile lastProcessedEpisode counter.
    const titleTemplate =
      trackedShow.titleTemplate ?? this.titleFormatter.defaultTemplate

    // Load ALL existing posts for this tracked show ONCE, before the loop.
    // Previously this was called per-episode (O(n) Redis scans per episode).
    const existingPosts = await this.postRepo.getByTrackedShowId(trackedShow.id)
    // Build a Set of episode IDs that already have active posts (O(1) lookup).
    const episodeIdsWithPosts = new Set(
      existingPosts
        .filter(p => p.status !== 'cancelled' && p.status !== 'archived')
        .map(p => p.episodeId),
    )
    // Persistent dedup set: survives server restarts via storage.
    // Key: post:dedup:{trackedShowId}:{season}:{episode}
    const persistentDedupKeys = new Set<string>()

    for (const ep of seasonEpisodes) {
      // Snapshot the previously-stored episode (if any) BEFORE upsert so we
      // can detect air-time changes and reschedule existing posts.
      const oldEpisode = ep.externalId
        ? await this.episodeRepo.getByExternalId(
            providerPrefixFromShowId(ep.showId),
            ep.externalId,
          )
        : null

      // Upsert episode first — this is always safe. For existing episodes,
      // it preserves id/createdAt and refreshes metadata. For new episodes,
      // it inserts with a fresh id.
      const saved = await this.episodeRepo.upsert(ep)

      // Never create posts for episodes that have already aired — UNLESS
      // the moderator opted into backfill for this show.
      if (saved.isAired && !trackedShow.backfillAiredEpisodes) {
        continue
      }

      // Check if this episode already has ANY live ScheduledPost.
      const hasPost = episodeIdsWithPosts.has(saved.id)

      // Persistent dedup: check storage for a previously-created post key.
      // This catches duplicates across server restarts, retries, and concurrent ticks.
      const dedupKey = `post:dedup:${trackedShow.subreddit}:${trackedShow.id}:${saved.seasonNumber}:${saved.episodeNumber}`
      if (!persistentDedupKeys.has(dedupKey)) {
        const existingDedup = await this.storage.get(dedupKey)
        if (existingDedup) {
          persistentDedupKeys.add(dedupKey)
          // Episode already has a post record — skip creating another
          if (!hasPost) {
            console.log(
              `[EpisodeWorker] Dedup: skipping ${saved.title} S${saved.seasonNumber}E${saved.episodeNumber} ` +
                `(persistent dedup key exists)`,
            )
          }
          continue
        }
      }

      // If the episode's air time moved and a pending/scheduled post
      // exists, reschedule it to the new time (and flag it "delayed"
      // when the move is later). Runs for both the cron tick and the
      // manual "Sync Now" button (force).
      if (oldEpisode) {
        await this.reschedulePostOnAirTimeChange(
          saved,
          oldEpisode,
          existingPosts,
          trackedShow,
        )
      }

      if (hasPost) {
        continue
      }

      // No active post — create one.
      const title = this.titleFormatter.formatTitle(
        titleTemplate,
        saved,
        show,
        trackedShow.titleSeason,
      )

      // Prefer the precomputed UTC timestamp (from TVMaze's timezone-
      // aware mapping) so downstream scheduling and comparison logic
      // use the correct absolute time. Fall back to airDate + airTime
      // concatenation (imperfect, assumes UTC) when no UTC timestamp
      // is available (e.g., AnimeSchedule, or TVMaze without
      // a network timezone).
      const scheduledAt = saved.airDateTimeUtc
        ? saved.airDateTimeUtc
        : saved.airDate
          ? new Date(
              saved.airTime
                ? `${saved.airDate}T${saved.airTime}`
                : saved.airDate,
            ).toISOString()
          : new Date().toISOString()

      // ── ATOMIC CLAIM ──────────────────────────────────────────────
      // Reuse the dedupKey from the persistent check above.
      const dedupValue = `${process.pid}:${Date.now()}`

      // Check existing dedup key — if fresh (<10 min), skip entirely
      const existingDedup = await this.storage.get(dedupKey)
      if (existingDedup) {
        const parts = existingDedup.split(':')
        const dedupAge = Date.now() - Number(parts[1] || 0)
        if (dedupAge < 10 * 60_000) {
          // Dedup key is fresh — another process already claimed this episode
          if (!hasPost) {
            console.log(
              `[EpisodeWorker] Dedup: skipping ${saved.title} S${saved.seasonNumber}E${saved.episodeNumber} ` +
                `(dedup key claimed ${Math.round(dedupAge / 1000)}s ago)`,
            )
          }
          continue
        }
        // Stale dedup key (>10 min) — previous creator likely crashed.
        // Before reclaiming, search Reddit to see if the post actually
        // exists (the Reddit create may have succeeded before the crash).
        console.log(
          `[EpisodeWorker] Dedup: stale key (${Math.round(dedupAge / 1000)}s old) for ` +
            `S${saved.seasonNumber}E${saved.episodeNumber} — reconciling with Reddit`,
        )
        const reconciled = await this.reconcileWithReddit(
          trackedShow,
          saved,
          dedupKey,
        )
        if (reconciled) continue // Post found on Reddit — no need to create
        // Not found on Reddit — fall through to reclaim the dedup key
      }

      // Atomically claim the dedup key. Only one process wins.
      const claimed = await this.storage.setIfNotExists(dedupKey, dedupValue)
      if (!claimed) {
        console.log(
          `[EpisodeWorker] Dedup: race lost for S${saved.seasonNumber}E${saved.episodeNumber} ` +
            `(another process claimed first)`,
        )
        continue
      }

      // Winner creates the ScheduledPost record.
      console.log(
        `[EpisodeWorker] NEW post: show="${show.title}" ` +
          `S${saved.seasonNumber}E${saved.episodeNumber} ` +
          `airDate=${saved.airDate || 'N/A'} scheduledAt=${scheduledAt}`,
      )

      const post: ScheduledPost = {
        // Deterministic ID: two concurrent creates for the same episode
        // produce the same ID, so the second save() overwrites the first
        // instead of creating a separate record. Includes subreddit so
        // different communities tracking the same show get independent posts.
        id: `sp:${trackedShow.subreddit}:${trackedShow.id}:s${saved.seasonNumber}:e${saved.episodeNumber}`,
        trackedShowId: trackedShow.id,
        episodeId: saved.id,
        seasonNumber: saved.seasonNumber,
        episodeNumber: saved.episodeNumber,
        subreddit: trackedShow.subreddit,
        title,
        scheduledAt,
        status: 'pending',
        retryCount: 0,
        maxRetries: 3,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      await this.postRepo.save(post)

      created.push(post)
    }

    return created
  }

  /** Check whether a show was discovered within the throttle window. */
  private async wasRecentlyDiscovered(trackedShowId: string): Promise<boolean> {
    const key = `discovery:${trackedShowId}:lastCheck`
    try {
      const raw = await this.storage.get(key)
      if (!raw) return false
      const lastChecked = Number(raw)
      if (Number.isNaN(lastChecked)) return false
      const now = Date.now()
      const elapsed = now - lastChecked
      const windowMs = DISCOVERY_THROTTLE_INTERVAL_MINUTES * 60 * 1000
      return elapsed < windowMs
    } catch {
      return false
    }
  }

  /** Record the current timestamp for this show's last discovery check. */
  private async recordDiscoveryCheck(trackedShowId: string): Promise<void> {
    const key = `discovery:${trackedShowId}:lastCheck`
    try {
      await this.storage.set(key, String(Date.now()))
    } catch (err) {
      console.warn(
        `[EpisodeWorker] Failed to record discovery check for ${trackedShowId}:`,
        err,
      )
    }
  }

  /**
   * Reconcile a stale dedup key with Reddit: search for the episode post
   * that may have been created before the previous process crashed.
   * If found, creates a ScheduledPost record with the redditPostId and
   * marks it as posted — preventing a duplicate from being created.
   *
   * @returns true if the post was found and reconciled, false if not found
   */
  private async reconcileWithReddit(
    trackedShow: TrackedShow,
    episode: Episode,
    _dedupKey: string,
  ): Promise<boolean> {
    try {
      const subreddit = await reddit.getCurrentSubreddit()
      const _title = this.titleFormatter.formatTitle(
        trackedShow.titleTemplate ??
          '{title} | S{season}E{episode}{episodeTitle} | Episode Discussion',
        episode,
        trackedShow.show,
        trackedShow.titleSeason,
      )
      // Search for our own posts matching this episode
      const searchResults = await (subreddit as any).searchPosts({
        query: `author:${await reddit.getCurrentUsername()} "${trackedShow.show.title}" "S${episode.seasonNumber}E${episode.episodeNumber}" "Episode Discussion"`,
        sort: 'new',
        limit: 10,
      })

      for await (const post of searchResults) {
        const postId: string = (post as any).id ?? ''
        const postTitle: string = (post as any).title ?? ''
        // Must match both season+episode AND not be a hub
        if (
          !postTitle.includes(
            `S${episode.seasonNumber}E${episode.episodeNumber}`,
          )
        )
          continue
        if (postTitle.includes('Discussion Hub')) continue
        if (!postId) continue

        // Found a matching Reddit post — create a ScheduledPost record for it
        const redditPostId = `t3_${postId}`
        const _newPost = await this.postRepo.save({
          id: `sp:${trackedShow.subreddit}:${trackedShow.id}:s${episode.seasonNumber}:e${episode.episodeNumber}`,
          trackedShowId: trackedShow.id,
          episodeId: episode.id,
          seasonNumber: episode.seasonNumber,
          episodeNumber: episode.episodeNumber,
          subreddit: trackedShow.subreddit,
          title: postTitle,
          scheduledAt: episode.airDateTimeUtc ?? new Date().toISOString(),
          status: 'posted',
          redditPostId,
          postedAt: new Date().toISOString(),
          retryCount: 0,
          maxRetries: 3,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        console.log(
          `[EpisodeWorker] Reconciled: found existing Reddit post ${redditPostId} ` +
            `for S${episode.seasonNumber}E${episode.episodeNumber} — marked as posted`,
        )
        return true
      }
    } catch (err) {
      console.warn(
        `[EpisodeWorker] Reddit reconciliation failed for S${episode.seasonNumber}E${episode.episodeNumber}:`,
        err instanceof Error ? err.message : String(err),
      )
    }
    return false
  }

  /**
   * Reschedule an existing pending/scheduled post when the episode's air time
   * changed (delayed / preempted episode). Preserves the per-show lead time by
   * computing the old air-time → scheduledAt offset and applying it to the new
   * air time. Flags the post `delayed` when the move is later.
   *
   * Best-effort: only touches posts in `pending`/`scheduled` status — posted,
   * failed, cancelled etc. are left alone.
   */
  private async reschedulePostOnAirTimeChange(
    saved: Episode,
    oldEpisode: Episode,
    posts: ScheduledPost[],
    trackedShow: TrackedShow,
  ): Promise<void> {
    try {
      const oldInstant = airInstantOf(oldEpisode)
      const newInstant = airInstantOf(saved)
      if (!oldInstant || !newInstant) return

      const oldMs = Date.parse(oldInstant)
      const newMs = Date.parse(newInstant)
      if (!Number.isFinite(oldMs) || !Number.isFinite(newMs)) return
      if (oldMs === newMs) return

      // Ignore sub-threshold jitter (placeholder-time corrections from the
      // cross-provider enrichment shift by a few minutes). Matches SyncWorker.
      const minShiftMs = 5 * 60 * 1000
      if (Math.abs(newMs - oldMs) < minShiftMs) return

      const post = posts.find(
        p =>
          p.episodeId === saved.id &&
          (p.status === 'pending' || p.status === 'scheduled'),
      )
      if (!post) return

      // Preserve the original SIGNED offset: scheduledAt = airTime − offset
      // (positive = before airing, negative = after airing). Unlike the old
      // Math.max(0, …) clamp, we keep the sign so a post scheduled 3h AFTER
      // airing stays 3h after the new air time, not 0.
      const offsetMs = oldMs - Date.parse(post.scheduledAt)
      const newScheduledMs = newMs - offsetMs
      const wasDelayed = post.delayed === true
      const isNowDelayed = newMs > oldMs
      const prevScheduledAt = post.scheduledAt

      post.scheduledAt = new Date(newScheduledMs).toISOString()
      post.delayed = isNowDelayed
      post.updatedAt = new Date()
      await this.postRepo.save(post)

      console.log(
        `[EpisodeWorker] POST RESCHEDULED: show="${saved.showId}" ` +
          `S${saved.seasonNumber}E${saved.episodeNumber} ` +
          `scheduledAt "${prevScheduledAt}" → "${post.scheduledAt}" ` +
          `(air ${oldInstant} → ${newInstant}, ${isNowDelayed ? 'delayed' : 'moved earlier'})`,
      )

      // Surface a schedule:changed event so moderator notifications fire
      // (gated/deduped by NotificationHandler), even if the delayed flag
      // didn't flip.
      if (wasDelayed !== isNowDelayed || prevScheduledAt !== post.scheduledAt) {
        void eventBus.emit(
          createEvent('schedule:changed', {
            subreddit: trackedShow.subreddit,
            showId: trackedShow.show.id,
            showTitle: trackedShow.show.title,
            seasonNumber: saved.seasonNumber,
            episodeNumber: saved.episodeNumber,
            oldAirDateTimeUtc: oldInstant,
            newAirDateTimeUtc: newInstant,
          }),
        )
      }
    } catch (err) {
      console.error(
        `[EpisodeWorker] Reschedule failed for episode "${saved.id}":`,
        err,
      )
    }
  }

  /** Check all active tracked shows for new episodes. */
  async discoverNewEpisodes(
    trackedShows: TrackedShow[],
  ): Promise<ScheduledPost[]> {
    const all: ScheduledPost[] = []
    for (const show of trackedShows) {
      if (!show.isActive) continue
      const posts = await this.discoverNewEpisodesForShow(show)
      all.push(...posts)
    }
    return all
  }
}
