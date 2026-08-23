/**
 * Worker responsible for discovering new episodes for tracked shows.
 * Runs periodically to query the provider for upcoming episodes and
 * creates ScheduledPost records for new, unprocessed episodes.
 *
 * Dedup strategy:
 *   - Uses EpisodeRepository.exists(provider, externalId) to check whether
 *     an episode has already been persisted. Only genuinely new episodes
 *     get a ScheduledPost. This replaces the old lastProcessedEpisode counter
 *     approach which was fragile (it couldn't handle re-fetched data or
 *     episodes arriving out of order).
 *   - Existing episodes are updated in-place via upsert (metadata refresh)
 *     but no duplicate ScheduledPost is created.
 *   - Per-show in-memory lock prevents concurrent discovery for the same
 *     tracked show (e.g. track handler background vs. scheduler tick).
 */

import {DISCOVERY_THROTTLE_INTERVAL_MINUTES} from '../../shared/constants/index.ts'
import type {Episode} from '../../shared/models/Episode.ts'
import type {Show} from '../../shared/models/Show.ts'
import type {ScheduledPost} from '../../shared/models/ScheduledPost.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {createEvent, eventBus} from '../events/index.ts'
import {TitleFormatter} from '../formatters/TitleFormatter.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {
  AIR_TIME_ENRICHMENT_VERSION,
  applyWeeklySlotToEpisodes,
  refreshWeeklyAirSlotIfNeeded,
} from '../utils/airTimeEnrichment.ts'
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

  // Per-show lock: prevents concurrent discovery for the same tracked show
  // (e.g. track handler background block vs. scheduler cron tick).
  // Each entry is a Promise that resolves when discovery completes.
  private static discoveryLocks = new Map<string, Promise<ScheduledPost[]>>()

  constructor(storage: StorageService) {
    this.episodeRepo = new EpisodeRepository(storage)
    this.postRepo = new PostRepository(storage)
    this.storage = storage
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
    promise.finally(() => EpisodeWorker.discoveryLocks.delete(trackedShow.id))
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
          const stored = JSON.parse(raw) as {weeklyAirSlot?: Show['weeklyAirSlot']}
          if (stored.weeklyAirSlot) {
            show.weeklyAirSlot = stored.weeklyAirSlot
            console.log(
              `[EpisodeWorker] Carried forward weeklyAirSlot from storage for "${show.title}": weekday=${stored.weeklyAirSlot.weekday} time=${stored.weeklyAirSlot.time}`,
            )
          }
        }
      } catch { /* non-fatal — will trigger a refresh below */ }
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

    // Only call the provider that sourced this show — avoid 404s from
    // running TVMaze IDs against AnimeSchedule APIs and vice versa.
    const sourceProvider = show.source
      ? providerRegistry.getProvider(show.source)
      : null
    const providers = sourceProvider
      ? [sourceProvider]
      : providerRegistry.getAllProviders()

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

    for (const provider of providers) {
      try {
        let episodes = await provider.getEpisodes(externalId)

        // Some providers (e.g. AnimeSchedule) only return the current
        // timetable entry (1 episode).  Supplement with SIMKL's full catalog
        // when the source provider returns very few episodes.
        if (episodes.length <= 1 && provider.name !== 'SIMKL') {
          const simkl = providerRegistry.getProvider('SIMKL')
          if (simkl) {
            try {
              // Search SIMKL by title to find the numeric ID.
              const simklResults = await simkl.searchShows(show.title)
              const simklId = simklResults[0]?.show?.externalId
              if (simklId) {
                const simklEps = await simkl.getEpisodes(simklId)
                if (simklEps.length > episodes.length) {
                  console.log(
                    `[EpisodeWorker] ${show.title}: supplementing ${episodes.length} ${provider.name} episode(s) with ${simklEps.length} SIMKL episodes (simklId=${simklId})`,
                  )
                  episodes = simklEps
                }
              }
            } catch { /* non-fatal — keep source provider's episodes */ }
          }
        }

        if (episodes.length === 0) continue

        // Normalize showId to the internal prefixed format so lookups match.
        for (const ep of episodes) {
          ep.showId = show.id
        }

        // ── Weekly air-slot enrichment ─────────────────────
        // v2: Apply the cached weeklyAirSlot (from AnimeSchedule) to
        // episodes that lack airTime.  No per-episode API calls — the slot
        // is refreshed by SyncWorker at the auto-sync interval.
        if (episodes.some(ep => !ep.airTime)) {
          // Apply cached slot (zero API calls).
          applyWeeklySlotToEpisodes(show, episodes)

          // Fallback: carry forward stored air times for episodes the slot
          // couldn't cover (e.g. no AnimeSchedule match yet, or episode is
          // outside the weekly pattern).
          if (episodes.some(ep => !ep.airTime)) {
            const stored = await this.episodeRepo.getByShowId(show.id)
            const storedById = new Map(stored.map(s => [s.externalId, s]))
            for (const ep of episodes) {
              if (ep.airTime) continue
              const prev = storedById.get(ep.externalId)
              if (
                prev?.airTime &&
                prev.airTimeVersion === AIR_TIME_ENRICHMENT_VERSION
              ) {
                ep.airTime = prev.airTime
                ep.airDateTimeUtc = prev.airDateTimeUtc
                ep.airTimeVersion = prev.airTimeVersion
              }
            }
          }

          // If this is the first track (no slot yet and no stored times),
          // trigger an immediate slot refresh so the user doesn't have to
          // wait for the next sync tick.
          const epWithoutTime = episodes.filter(ep => !ep.airTime).length
          console.log(
            `[EpisodeWorker] ${show.title}: ${epWithoutTime}/${episodes.length} episodes lack airTime, weeklyAirSlot=${show.weeklyAirSlot ? 'set' : 'null'}`,
          )
          if (
            !show.weeklyAirSlot &&
            episodes.some(ep => !ep.airTime)
          ) {
            let autoSyncIntervalMs = 6 * 3600_000
            try {
              const settings = await this.storage.get(
                `settings:${trackedShow.subreddit}`,
              )
              if (settings) {
                const parsed = JSON.parse(settings) as {autoSyncIntervalHours?: number}
                if (parsed.autoSyncIntervalHours) {
                  autoSyncIntervalMs = parsed.autoSyncIntervalHours * 3600_000
                }
              }
            } catch { /* use default */ }
            console.log(
              `[EpisodeWorker] ${show.title}: calling refreshWeeklyAirSlotIfNeeded (intervalMs=${autoSyncIntervalMs})`,
            )
            const slotChanged = await refreshWeeklyAirSlotIfNeeded(
              trackedShow,
              autoSyncIntervalMs,
            )
            console.log(
              `[EpisodeWorker] ${show.title}: refreshWeeklyAirSlotIfNeeded returned ${slotChanged}, weeklyAirSlot=${JSON.stringify(show.weeklyAirSlot)}`,
            )
            if (slotChanged) {
              await this.storage.set(
                `tracked:${trackedShow.id}`,
                JSON.stringify(trackedShow),
              )
              await this.storage.set(
                `show:${trackedShow.show.id}`,
                JSON.stringify(trackedShow.show),
              )
              applyWeeklySlotToEpisodes(show, episodes)
            }
          }
        }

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
        const existingPosts = await this.postRepo.getByTrackedShowId(
          trackedShow.id,
        )
        // Build a Set of episode IDs that already have active posts (O(1) lookup).
        const episodeIdsWithPosts = new Set(
          existingPosts
            .filter(p => p.status !== 'cancelled' && p.status !== 'archived')
            .map(p => p.episodeId),
        )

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

          console.log(
            `[EpisodeWorker] NEW post: show="${show.title}" ` +
              `S${saved.seasonNumber}E${saved.episodeNumber} ` +
              `airDate=${saved.airDate || 'N/A'} scheduledAt=${scheduledAt}`,
          )

          const post: ScheduledPost = {
            id: `sp-${Date.now()}-${saved.seasonNumber}-${saved.episodeNumber}`,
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

          // Inline dedup: re-check if a concurrent caller already created
          // a post for this episode. If so, cancel ours immediately — no
          // waiting for the 15-min cleanup cycle.
          const postCheck = await this.postRepo.getByTrackedShowId(trackedShow.id)
          const dupes = postCheck.filter(
            p =>
              p.episodeId === saved.id &&
              p.id !== post.id &&
              p.status !== 'cancelled' &&
              p.status !== 'archived',
          )
          if (dupes.length > 0) {
            // Another post already exists for this episode — cancel ours
            await this.postRepo.updateStatus(post.id, 'cancelled')
            console.log(
              `[EpisodeWorker] Dedup: cancelled inline duplicate post "${post.id}" ` +
                `(episodeId=${saved.id}) — existing post "${dupes[0].id}" kept`,
            )
            continue
          }

          created.push(post)
        }

        return created
      } catch (err) {
        console.warn(
          `[EpisodeWorker] Provider ${provider.name} failed for "${show.title}": ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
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
