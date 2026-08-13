/**
 * Service responsible for managing episode data.
 * Handles episode lookups, matching against tracked shows,
 * and determining which episodes need discussion threads.
 */
import type {Episode} from '../../../shared/models/Episode.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {eventBus} from '../../events/EventBus.ts'
import {createEvent} from '../../events/types.ts'
import {EpisodeRepository} from '../../repositories/EpisodeRepository.ts'
import {EpisodeWorker} from '../../workers/EpisodeWorker.ts'
import type {StorageService} from '../storage/StorageService.ts'

export class EpisodeService {
  private episodeRepo: EpisodeRepository
  private episodeWorker: EpisodeWorker

  constructor(storage: StorageService) {
    this.episodeRepo = new EpisodeRepository(storage)
    this.episodeWorker = new EpisodeWorker(storage)
  }

  /** Get all episodes for a tracked show, sorted by season/episode. */
  async getEpisodesForShow(showId: string): Promise<Episode[]> {
    return this.episodeRepo.getByShowId(showId)
  }

  /** Get upcoming (not yet aired) episodes for a tracked show. */
  async getUpcomingEpisodes(showId: string): Promise<Episode[]> {
    return this.episodeRepo.getUpcomingByShowId(showId)
  }

  /** Get episodes within a date range for scheduling. */
  async getEpisodesInRange(
    fromDate: string,
    toDate: string,
  ): Promise<Episode[]> {
    return this.episodeRepo.getByAirDateRange(fromDate, toDate)
  }

  /** Get the next unprocessed episode for a tracked show. */
  async findNextUnprocessed(trackedShow: TrackedShow): Promise<Episode | null> {
    const episodes = await this.episodeRepo.getByShowId(trackedShow.show.id)
    const lastSeason = trackedShow.lastProcessedSeason ?? 0
    const lastEpisode = trackedShow.lastProcessedEpisode ?? 0

    for (const ep of episodes) {
      if (ep.seasonNumber > lastSeason) return ep
      if (ep.seasonNumber === lastSeason && ep.episodeNumber > lastEpisode)
        return ep
    }

    return null
  }

  /** Refresh episode data for a specific show from its provider. */
  async refreshEpisodesForShow(trackedShow: TrackedShow): Promise<Episode[]> {
    const posts =
      await this.episodeWorker.discoverNewEpisodesForShow(trackedShow)
    await eventBus.emit(
      createEvent('episodes:synced', {
        showId: trackedShow.show.id,
        count: posts.length,
        title: trackedShow.show.title,
      }),
    )
    return this.episodeRepo.getByShowId(trackedShow.show.id)
  }

  /** Mark episodes as processed for a tracked show. */
  async markProcessed(episodeId: string, trackedShowId: string): Promise<void> {
    await eventBus.emit(
      createEvent('episode:synced', {
        episodeId,
        trackedShowId,
      }),
    )
  }

  /** Get all upcoming episodes across all tracked shows. */
  async getAllUpcoming(trackedShows: TrackedShow[]): Promise<Episode[]> {
    const all: Episode[] = []
    for (const show of trackedShows) {
      if (!show.isActive) continue
      const episodes = await this.getUpcomingEpisodes(show.show.id)
      all.push(...episodes)
    }
    all.sort((a, b) => (a.airDate || '').localeCompare(b.airDate || ''))
    return all
  }
}
