/**
 * Worker responsible for synchronizing show/episode data from providers
 * into the local repository. Handles data freshness and updates.
 *
 * Sync strategy:
 *   - Upserts episodes (preserves IDs + createdAt for existing episodes,
 *     inserts new ones) instead of the old delete-all-then-recreate approach.
 *   - Uses show.externalId (when available) to call providers, avoiding
 *     brittle regex-based ID parsing.
 */
import type {Episode} from '../../shared/models/Episode.ts'
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {decodeHtmlEntities} from '../../shared/utils/decodeHtmlEntities.ts'
import {createEvent, eventBus} from '../events/index.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {ShowRepository} from '../repositories/ShowRepository.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {
  AIR_TIME_ENRICHMENT_VERSION,
  applyWeeklySlotToEpisodes,
  refreshWeeklyAirSlotIfNeeded,
} from '../utils/airTimeEnrichment.ts'
import {enrichShowLinksFromAniList} from '../utils/anilistLinkEnrichment.ts'
import {extractExternalIdFromShowId} from '../utils/showUtils.ts'

export class SyncWorker {
  private storage: StorageService
  private showRepo: ShowRepository
  private episodeRepo: EpisodeRepository

  constructor(storage: StorageService) {
    this.storage = storage
    this.showRepo = new ShowRepository(storage)
    this.episodeRepo = new EpisodeRepository(storage)
  }

  /** Refresh data for a single tracked show from its provider. */
  async syncShow(trackedShow: TrackedShow): Promise<void> {
    let show = trackedShow.show

    // Prefer explicit externalId; fall back to parsing the internal ID for
    // backward compatibility with shows saved before the field was added.
    const externalId = show.externalId ?? extractExternalIdFromShowId(show.id)

    // Guard: a corrupted show id (e.g. "simkl-undefined") yields an externalId
    // of "undefined" which SIMKL answers with a garbage 200 — skip entirely so
    // the corrupted state can never be refreshed further.
    if (!externalId || externalId === 'undefined' || externalId === 'null') {
      console.warn(
        `[Sync] Invalid externalId "${externalId}" for tracked show "${trackedShow.show.title}" (${trackedShow.id}) — skipping sync`,
      )
      return
    }

    // Only call the provider that sourced this show — avoid 404s from
    // running TVMaze IDs against AnimeSchedule APIs and vice versa.
    const sourceProvider = show.source
      ? providerRegistry.getProvider(show.source)
      : null
    const providers = sourceProvider
      ? [sourceProvider]
      : providerRegistry.getAllProviders()

    for (const provider of providers) {
      try {
        // Refresh show metadata
        const freshShow = await provider.getShow(externalId)
        if (freshShow) {
          // Ensure externalId is set on the Show model for future lookups
          if (!freshShow.externalId) {
            freshShow.externalId = externalId
          }
          // Guard: never replace a valid tracked show with a corrupted one
          // (e.g. id "simkl-undefined" / missing title). A bad freshShow must
          // not clobber the good show object the user tracked.
          const idOk = freshShow.id && !freshShow.id.endsWith('undefined')
          if (!idOk || !freshShow.title) {
            console.warn(
              `[Sync] getShow(${externalId}) returned an invalid show ` +
                `(id="${freshShow.id}", title="${freshShow.title}") — keeping existing tracked show data`,
            )
          } else {
            freshShow.createdAt = trackedShow.show.createdAt
            freshShow.updatedAt = new Date()
            // Preserve a previously-backfilled broadcast timezone and the
            // AniList external/streaming links when the fresh detail doesn't
            // carry them (e.g. SIMKL has no country and no link data).
            if (!freshShow.timezone)
              freshShow.timezone = trackedShow.show.timezone
            if (!freshShow.externalLinks?.length)
              freshShow.externalLinks = trackedShow.show.externalLinks
            if (!freshShow.streamingLinks?.length)
              freshShow.streamingLinks = trackedShow.show.streamingLinks
            if (!freshShow.writers?.length)
              freshShow.writers = trackedShow.show.writers
            if (!freshShow.directors?.length)
              freshShow.directors = trackedShow.show.directors
            await this.showRepo.save(freshShow)
            // Decode HTML entities from provider title (e.g. &#039; → ')
            freshShow.title = decodeHtmlEntities(freshShow.title)
            // Persist the enriched show back into the tracked show too, so the
            // posting flow (which reads trackedShow.show) picks up metadata the
            // search result didn't have (e.g. SIMKL studios/producers).
            // Preserve weeklyAirSlot from the previous show record —
            // freshShow from the provider never carries it.
            if (!freshShow.weeklyAirSlot && trackedShow.show.weeklyAirSlot) {
              freshShow.weeklyAirSlot = trackedShow.show.weeklyAirSlot
            }
            trackedShow.show = freshShow
            show = freshShow // re-sync local alias after replacement
            await this.storage.set(
              `tracked:${trackedShow.id}`,
              JSON.stringify(trackedShow),
            )
          }
        }

        // Cross-provider AniList link enrichment: merge official/streaming
        // links (Tencent, WeTV, Bilibili, Weibo…) into shows that don't have
        // them — regardless of which provider sourced the show.
        if (await enrichShowLinksFromAniList(trackedShow)) {
          await this.storage.set(
            `tracked:${trackedShow.id}`,
            JSON.stringify(trackedShow),
          )
          await this.storage.set(
            `show:${trackedShow.show.id}`,
            JSON.stringify(trackedShow.show),
          )
        }

        // Refresh episodes — upsert instead of delete+save so existing
        // episodes keep their IDs, createdAt timestamps, and index entries.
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
                    `[SyncWorker] ${show.title}: supplementing ${episodes.length} ${provider.name} episode(s) with ${simklEps.length} SIMKL episodes (simklId=${simklId})`,
                  )
                  episodes = simklEps
                }
              }
            } catch { /* non-fatal — keep source provider's episodes */ }
          }
        }

        if (episodes.length > 0) {
          // Normalize showId to the internal prefixed format so lookups work.
          for (const ep of episodes) {
            ep.showId = trackedShow.show.id
          }

          // ── Weekly air-slot enrichment ─────────────────────
          // v2: Fetch the show's weekly broadcast slot from AnimeSchedule
          // ONCE (or when the auto-sync interval has elapsed / show is
          // delayed), cache it as show.weeklyAirSlot, then apply it to
          // every episode that lacks an airTime.  No per-episode API calls.
          const episodesWithoutTime = episodes.filter(ep => !ep.airTime).length
          console.log(
            `[SyncWorker] ${show.title}: ${episodesWithoutTime}/${episodes.length} episodes lack airTime, weeklyAirSlot=${show.weeklyAirSlot ? 'set' : 'null'}`,
          )
          if (episodes.some(ep => !ep.airTime)) {
            // Determine the auto-sync interval for re-validation.
            let autoSyncIntervalMs = 6 * 3600_000 // 6h default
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
              `[SyncWorker] ${show.title}: calling refreshWeeklyAirSlotIfNeeded (intervalMs=${autoSyncIntervalMs})`,
            )
            const slotChanged = await refreshWeeklyAirSlotIfNeeded(
              trackedShow,
              autoSyncIntervalMs,
            )
            console.log(
              `[SyncWorker] ${show.title}: refreshWeeklyAirSlotIfNeeded returned ${slotChanged}, weeklyAirSlot=${JSON.stringify(show.weeklyAirSlot)}`,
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
            }

            // Apply the cached slot to episodes that still lack airTime.
            applyWeeklySlotToEpisodes(trackedShow.show, episodes)

            // Fallback: carry forward stored air times for episodes the slot
            // couldn't cover (e.g. no AnimeSchedule match, or episode is
            // outside the weekly pattern).
            if (episodes.some(ep => !ep.airTime)) {
              const stored = await this.episodeRepo.getByShowId(
                trackedShow.show.id,
              )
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
          }

          // Detect meaningful air-time shifts before persisting so moderators
          // can be notified when an episode's schedule changes.
          await this.detectAirTimeChanges(trackedShow, episodes)

          await this.episodeRepo.upsertMany(episodes)
        }

        return // Successfully synced with this provider
      } catch (err) {
        // Best-effort outage alert — gated + deduped by the notification service.
        void eventBus.emit(
          createEvent('provider:unavailable', {
            provider: provider.name,
            subreddit: trackedShow.subreddit,
            showTitle: trackedShow.show.title,
            error: err instanceof Error ? err.message : String(err),
          }),
        )
      }
    }
  }

  /**
   * Emit schedule:changed for episodes whose stored air time moved by ≥ 5 min
   * (placeholder-time corrections from the enrichment are excluded by the
   * threshold). Best-effort — detection failures must not break the sync.
   */
  private async detectAirTimeChanges(
    trackedShow: TrackedShow,
    freshEpisodes: Episode[],
  ): Promise<void> {
    try {
      const stored = await this.episodeRepo.getByShowId(trackedShow.show.id)
      const storedByExt = new Map(stored.map(s => [s.externalId, s]))
      const minShiftMs = 5 * 60 * 1000
      for (const ep of freshEpisodes) {
        const prev = ep.externalId ? storedByExt.get(ep.externalId) : undefined
        if (!prev?.airDateTimeUtc || !ep.airDateTimeUtc) continue
        const oldMs = new Date(prev.airDateTimeUtc).getTime()
        const newMs = new Date(ep.airDateTimeUtc).getTime()
        if (!Number.isFinite(oldMs) || !Number.isFinite(newMs)) continue
        if (Math.abs(newMs - oldMs) < minShiftMs) continue
        void eventBus.emit(
          createEvent('schedule:changed', {
            subreddit: trackedShow.subreddit,
            showId: trackedShow.show.id,
            showTitle: trackedShow.show.title,
            seasonNumber: ep.seasonNumber,
            episodeNumber: ep.episodeNumber,
            oldAirDateTimeUtc: prev.airDateTimeUtc,
            newAirDateTimeUtc: ep.airDateTimeUtc,
          }),
        )
      }
    } catch (err) {
      console.error('[Sync] Air-time change detection failed:', err)
    }
  }

  /** Refresh data for all tracked shows. */
  async syncTrackedShows(trackedShows: TrackedShow[]): Promise<void> {
    for (const show of trackedShows) {
      if (!show.isActive) continue
      await this.syncShow(show)
    }
  }
}
