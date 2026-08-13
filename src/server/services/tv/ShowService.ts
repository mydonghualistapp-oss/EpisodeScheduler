/**
 * Service responsible for fetching and managing show metadata.
 * Wraps providers and ShowRepository for unified show management.
 */
import type {Show} from '../../../shared/models/Show.ts'
import {eventBus} from '../../events/EventBus.ts'
import {createEvent} from '../../events/types.ts'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import {ShowRepository} from '../../repositories/ShowRepository.ts'
import type {StorageService} from '../storage/StorageService.ts'

export class ShowService {
  private showRepo: ShowRepository

  constructor(storage: StorageService) {
    this.showRepo = new ShowRepository(storage)
  }

  /** Search for shows by title across all providers. */
  async searchShows(query: string): Promise<{
    shows: Show[]
    providerStatus: {total: number; succeeded: number; failed: number}
  }> {
    const {results, providerStatus} = await providerRegistry.searchAll(query)
    return {shows: results.map(r => r.show), providerStatus}
  }

  /** Fetch a show by its external API ID from the provider. */
  async getShowByExternalId(
    externalId: string,
    providerName?: string,
  ): Promise<Show | null> {
    if (providerName) {
      const provider = providerRegistry.getProvider(providerName)
      if (provider) {
        const show = await provider.getShow(externalId)
        if (show) {
          await eventBus.emit(
            createEvent('sync:completed', {
              showId: show.id,
              provider: providerName,
            }),
          )
          return show
        }
      }
      return null
    }

    // Try all providers
    for (const provider of providerRegistry.getAllProviders()) {
      try {
        const show = await provider.getShow(externalId)
        if (show) {
          await eventBus.emit(
            createEvent('sync:completed', {
              showId: show.id,
              provider: provider.name,
            }),
          )
          return show
        }
      } catch {}
    }
    return null
  }

  /** Fetch all episodes for a given show from its provider. */
  async getShowEpisodes(
    externalId: string,
    providerName?: string,
  ): Promise<void> {
    const providers = providerName
      ? [providerRegistry.getProvider(providerName)].filter(Boolean)
      : providerRegistry.getAllProviders()

    for (const provider of providers) {
      try {
        const episodes = await provider!.getEpisodes(externalId)
        if (episodes.length > 0) {
          await eventBus.emit(
            createEvent('episodes:synced', {
              showId: externalId,
              count: episodes.length,
              provider: provider!.name,
            }),
          )
          return
        }
      } catch {}
    }
  }

  /** Save show to local storage. */
  async saveShow(show: Show): Promise<void> {
    await this.showRepo.save(show)
    await eventBus.emit(
      createEvent('show:added', {showId: show.id, title: show.title}),
    )
  }

  /** Get a show by its internal ID. */
  async getShowById(id: string): Promise<Show | null> {
    return this.showRepo.getById(id)
  }

  /** Delete a show by ID. */
  async deleteShow(id: string): Promise<void> {
    await this.showRepo.delete(id)
    await eventBus.emit(createEvent('show:removed', {showId: id}))
  }
}
