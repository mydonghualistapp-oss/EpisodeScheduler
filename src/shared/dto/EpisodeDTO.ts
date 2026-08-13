/**
 * Data Transfer Object for episode data sent between client and server.
 *
 * TODO: Update fields as API contracts are finalized.
 */
export interface EpisodeDTO {
  externalId: string
  showId: string
  seasonNumber: number
  episodeNumber: number
  title: string
  airDate: string
  airTime?: string
  summary?: string
}
