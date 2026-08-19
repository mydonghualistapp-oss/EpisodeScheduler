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
 */

import type {ScheduledPost} from '../../shared/models/ScheduledPost.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import type {Episode} from '../../shared/models/Episode.ts'
import {TitleFormatter} from '../formatters/TitleFormatter.ts'
import {createEvent, eventBus} from '../events/index.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {PostRepository} from '../repositories/PostRepository.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {
  AIR_TIME_ENRICHMENT_VERSION,
  enrichEpisodesAirTimeFromAnimeSchedule,
} from '../utils/airTimeEnrichment.ts'
import {DISCOVERY_THROTTLE_INTERVAL_MINUTES} from '../../shared/constants/index.ts'

/**
 * Extract the bare provider ID from the internal show ID for backward
 * compatibility when show.externalId is not set.
 */
function extractExternalIdFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  if (idx < 0) return showId
  return showId.slice(idx + 1)
}

/** Extract the provider prefix from an internal show ID (e.g. "simkl-355" → "simkl").
 *  Uses the first hyphen (same convention as EpisodeRepository) so route-based
 *  IDs like "animeschedule-koupen-chan" still resolve to "animeschedule". */
function providerPrefixFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  return idx > 0 ? showId.slice(0, idx) : showId
}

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
    const created: ScheduledPost[] = []

    const show = trackedShow.show
    const externalId = show.externalId ?? extractExternalIdFromShowId(show.id)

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

    for (const provider of providers) {
      try {
        const episodes = await provider.getEpisodes(externalId)
        if (episodes.length === 0) continue

        // Normalize showId to the internal prefixed format so lookups match.
        for (const ep of episodes) {
          ep.showId = show.id
        }

        // Cross-provider air-time enrichment (shared with SyncWorker): SIMKL
        // stores donghua dates as midnight placeholders with no real air time;
        // AnimeSchedule knows the actual weekly slot. Without this the 15-min
        // discovery tick would re-persist the placeholder dates and wipe the
        // real air time the sync computed.
        if (episodes.some(ep => !ep.airTime)) {
          // Carry forward already-enriched air times from storage before
          // hitting AnimeSchedule again — SIMKL never provides times, so the
          // fresh fetch is always empty; this keeps the API call to a
          // one-time enrichment per episode instead of every tick.
          const stored = await this.episodeRepo.getByShowId(show.id)
          const storedById = new Map(stored.map(s => [s.externalId, s]))
          for (const ep of episodes) {
            if (ep.airTime) continue
            const prev = storedById.get(ep.externalId)
            // Only carry forward values produced by the current enrichment
            // logic — stale entries (older or missing version) are left for
            // re-enrichment instead of reusing their buggy airDateTimeUtc.
            // Copy airTimeVersion too, or the next upsert would strip it and
            // the enrichment would re-run (and possibly wipe good data) again.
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
        if (episodes.some(ep => !ep.airTime)) {
          await enrichEpisodesAirTimeFromAnimeSchedule(trackedShow, episodes)
          // The util may have backfilled the broadcast timezone.
          await this.storage.set(
            `tracked:${trackedShow.id}`,
            JSON.stringify(trackedShow),
          )
          await this.storage.set(
            `show:${trackedShow.show.id}`,
            JSON.stringify(trackedShow.show),
          )
          // Never wipe previously-computed air times: if the enrichment left
          // episodes without a time (failed / rate-limited / no match), restore
          // the stored values so the countdown doesn't regress to placeholders.
          const stored = await this.episodeRepo.getByShowId(show.id)
          const storedById = new Map(stored.map(s => [s.externalId, s]))
          for (const ep of episodes) {
            if (ep.airTime) continue
            const prev = storedById.get(ep.externalId)
            if (prev?.airTime) {
              ep.airTime = prev.airTime
              ep.airDateTimeUtc = prev.airDateTimeUtc
              ep.airTimeVersion = prev.airTimeVersion
            }
          }
        }

        // Filter to tracked season only
        const seasonEpisodes = episodes.filter(
          ep => ep.seasonNumber === trackedShow.season,
        )
        if (seasonEpisodes.length === 0) return []

        // Determine which episodes are genuinely new using the repository's
        // O(1) external-ID index instead of the fragile lastProcessedEpisode counter.
        const titleTemplate =
          trackedShow.titleTemplate ?? this.titleFormatter.defaultTemplate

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
          // The isAired flag comes from the provider (TVMaze timezone-corrected
          // or AnimeSchedule date comparison). Without this gate, each scheduler
          // tick creates pending posts for aired episodes, then the next tick
          // cancels them (air-date-in-past), causing the UI to flip between
          // "Aired" and "Pending" on every refresh. With backfill enabled, aired
          // episodes DO get pending posts so they can be posted immediately.
          if (saved.isAired && !trackedShow.backfillAiredEpisodes) {
            continue
          }

          // Check if this episode already has ANY live ScheduledPost.
          // Only cancelled/archived records are "dead" — pending, scheduled,
          // posting, posted, retrying, and failed all mean a record exists
          // for this episode and must NOT be created again.
          // (This previously only blocked pending/scheduled, which let the next
          // tick create a duplicate as soon as a post reached "posted".)
          const existingPosts = await this.postRepo.getByTrackedShowId(
            trackedShow.id,
          )
          const hasPost = existingPosts.some(
            p =>
              p.episodeId === saved.id &&
              p.status !== 'cancelled' &&
              p.status !== 'archived',
          )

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
          created.push(post)
        }

        return created
      } catch {}
    }

    // Record that we attempted discovery, so the next tick within the
    // throttle window skips provider.getEpisodes() for this show.
    await this.recordDiscoveryCheck(trackedShow.id)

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
      console.warn(`[EpisodeWorker] Failed to record discovery check for ${trackedShowId}:`, err)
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

      // Preserve the original lead time: scheduledAt = airTime − lead.
      const leadMs = Math.max(0, oldMs - Date.parse(post.scheduledAt))
      const newScheduledMs = newMs - leadMs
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
