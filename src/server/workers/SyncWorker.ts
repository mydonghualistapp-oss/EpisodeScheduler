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
import {simklAirSlotCache} from '../providers/tvmaze/TVMazeProvider.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {ShowRepository} from '../repositories/ShowRepository.ts'
import {
  CalendarResolver,
  calendarToEpisode,
} from '../services/calendar/CalendarResolver.ts'
import type {StorageService} from '../services/storage/StorageService.ts'
import {refreshWeeklyAirSlotIfNeeded} from '../utils/airTimeEnrichment.ts'
import {enrichShowLinksFromAniList} from '../utils/anilistLinkEnrichment.ts'
import {extractExternalIdFromShowId} from '../utils/showUtils.ts'
import {enrichShowFromSimklTv} from '../utils/simklTvEnrichment.ts'

export class SyncWorker {
  private storage: StorageService
  private showRepo: ShowRepository
  private episodeRepo: EpisodeRepository
  private calendarResolver: CalendarResolver

  constructor(storage: StorageService) {
    this.storage = storage
    this.showRepo = new ShowRepository(storage)
    this.episodeRepo = new EpisodeRepository(storage)
    this.calendarResolver = new CalendarResolver(storage)
  }

  /** Refresh data for a single tracked show from its provider. */
  async syncShow(trackedShow: TrackedShow): Promise<void> {
    // Skip completed shows — no new episodes expected, no enrichment needed.
    if (trackedShow.isComplete) return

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
            // Preserve weeklyAirSlot, certification, and country from the
            // previous show record — freshShow from the provider never
            // carries them. Must happen BEFORE saving to showRepo so the
            // persisted record includes these enriched fields.
            if (!freshShow.weeklyAirSlot && trackedShow.show.weeklyAirSlot) {
              freshShow.weeklyAirSlot = trackedShow.show.weeklyAirSlot
            }
            if (!freshShow.certification && trackedShow.show.certification) {
              freshShow.certification = trackedShow.show.certification
            }
            if (!freshShow.country && trackedShow.show.country) {
              freshShow.country = trackedShow.show.country
            }
            if (!freshShow.simklId && trackedShow.show.simklId) {
              freshShow.simklId = trackedShow.show.simklId
            }
            // Decode HTML entities from provider title (e.g. &#039; → ')
            freshShow.title = decodeHtmlEntities(freshShow.title)
            trackedShow.show = freshShow
            show = freshShow // re-sync local alias after replacement
            // Save to both show record and tracked record with preserved fields.
            await this.showRepo.save(freshShow)
            await this.storage.set(
              `tracked:${trackedShow.id}`,
              JSON.stringify(trackedShow),
            )
          }
        }

        // Cross-provider AniList link enrichment: merge official/streaming
        // links (Tencent, WeTV, Bilibili, Weibo…) into shows that don't have
        // them — regardless of which provider sourced the show.
        if (await enrichShowLinksFromAniList(trackedShow, this.storage)) {
          await this.storage.set(
            `tracked:${trackedShow.id}`,
            JSON.stringify(trackedShow),
          )
          await this.storage.set(
            `show:${trackedShow.show.id}`,
            JSON.stringify(trackedShow.show),
          )
        }

        // Cross-provider SIMKL TV enrichment: pull air time, timezone, and
        // network for Western TV shows (TVMaze/TVDB) that lack this data.
        // Skip if weeklyAirSlot is already set (previous enrichment).
        // Must run BEFORE CalendarResolver so the resolver can read
        // show.weeklyAirSlot for time enrichment.
        const hadSlot = !!trackedShow.show.weeklyAirSlot
        if (!hadSlot) {
          if (await enrichShowFromSimklTv(trackedShow, this.storage)) {
            await this.showRepo.save(trackedShow.show)
            await this.storage.set(
              `tracked:${trackedShow.id}`,
              JSON.stringify(trackedShow),
            )
            // Populate the in-memory cache so TVMazeProvider.getEpisodes()
            // uses the cached slot instead of hitting SIMKL every tick.
            const enrichedSlot = trackedShow.show.weeklyAirSlot
            if (enrichedSlot && show.externalId) {
              simklAirSlotCache.set(show.externalId, {
                time: enrichedSlot.time,
                timezone: enrichedSlot.timezone,
              })
            }
            // Invalidate calendar cache — slot was just set, old calendar
            // entries lack the enriched air times.
            await this.calendarResolver.invalidate(show.id)
          }
        }

        // ── Refresh episodes via CalendarResolver ────────────────────
        // The CalendarResolver is the single boundary for calendar data.
        // It handles provider calls, time enrichment, and caching.
        // Show metadata refresh (above) and weeklyAirSlot enrichment
        // (below) stay outside the resolver — they're show-level, not
        // episode-level.

        // AnimeSchedule weekly slot enrichment — only for SIMKL-sourced
        // shows (anime/donghua). Must run BEFORE CalendarResolver so the
        // resolver can read show.weeklyAirSlot for time enrichment.
        const isAnimeDonghua = show.source === 'SIMKL'
        if (isAnimeDonghua && !show.weeklyAirSlot) {
          let autoSyncIntervalMs = 6 * 3600_000 // 6h default
          try {
            const settings = await this.storage.get(
              `settings:${trackedShow.subreddit}`,
            )
            if (settings) {
              const parsed = JSON.parse(settings) as {
                autoSyncIntervalHours?: number
              }
              if (parsed.autoSyncIntervalHours) {
                autoSyncIntervalMs = parsed.autoSyncIntervalHours * 3600_000
              }
            }
          } catch {
            /* use default */
          }

          const slotChanged = await refreshWeeklyAirSlotIfNeeded(
            trackedShow,
            autoSyncIntervalMs,
            this.storage,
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
            // Invalidate calendar cache — the slot changed, so enrichment
            // results are stale.
            await this.calendarResolver.invalidate(show.id)
          }
        }

        // Resolve calendar — replaces direct provider.getEpisodes() +
        // applyWeeklySlotToEpisodes() + stored-airTime fallback.
        const calendar =
          await this.calendarResolver.resolveCalendar(trackedShow)
        if (calendar && calendar.entries.length > 0) {
          const episodes = calendar.entries.map(e =>
            calendarToEpisode(e, show.id),
          )

          console.log(
            `[SyncWorker] ${show.title}: CalendarResolver returned ${episodes.length} episodes ` +
              `(status=${calendar.resolutionStatus}, providers=${calendar.providersConsulted.join(',')})` +
              (calendar.warnings.length > 0
                ? ` warnings=[${calendar.warnings.join('; ')}]`
                : ''),
          )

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
