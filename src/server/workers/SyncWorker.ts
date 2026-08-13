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
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {ShowRepository} from '../repositories/ShowRepository.ts'
import {EpisodeRepository} from '../repositories/EpisodeRepository.ts'
import {StorageService} from '../services/storage/StorageService.ts'

/**
 * Extract the bare provider ID from the internal show ID for backward
 * compatibility when show.externalId is not set.
 * e.g. "tvmaze-355" → "355", "animeschedule-swallowed-star" → "swallowed-star"
 */
function extractExternalIdFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  if (idx < 0) return showId
  return showId.slice(idx + 1)
}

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
    const show = trackedShow.show

    // Prefer explicit externalId; fall back to parsing the internal ID for
    // backward compatibility with shows saved before the field was added.
    const externalId = show.externalId ?? extractExternalIdFromShowId(show.id)

    // Guard: a corrupted show id (e.g. "simkl-undefined") yields an externalId
    // of "undefined" which SIMKL answers with a garbage 200 — skip entirely so
    // the corrupted state can never be refreshed further.
    if (!externalId || externalId === 'undefined' || externalId === 'null') {
      console.warn(`[Sync] Invalid externalId "${externalId}" for tracked show "${trackedShow.show.title}" (${trackedShow.id}) — skipping sync`)
      return
    }

    // Only call the provider that sourced this show — avoid 404s from
    // running TVMaze IDs against AnimeSchedule APIs and vice versa.
    const sourceProvider = show.source ? providerRegistry.getProvider(show.source) : null
    const providers = sourceProvider ? [sourceProvider] : providerRegistry.getAllProviders()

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
            await this.showRepo.save(freshShow)
            // Persist the enriched show back into the tracked show too, so the
            // posting flow (which reads trackedShow.show) picks up metadata the
            // search result didn't have (e.g. SIMKL studios/producers).
            trackedShow.show = freshShow
            await this.storage.set(`tracked:${trackedShow.id}`, JSON.stringify(trackedShow))
          }
        }

        // Refresh episodes — upsert instead of delete+save so existing
        // episodes keep their IDs, createdAt timestamps, and index entries.
        const episodes = await provider.getEpisodes(externalId)
        if (episodes.length > 0) {
          // Normalize showId to the internal prefixed format so lookups work.
          for (const ep of episodes) {
            ep.showId = trackedShow.show.id
          }
          await this.episodeRepo.upsertMany(episodes)
        }

        return // Successfully synced with this provider
      } catch {
        continue // Try next provider
      }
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