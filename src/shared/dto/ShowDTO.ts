/**
 * Data Transfer Object for show data sent between client and server.
 * Contains only the fields needed for API communication,
 * stripping internal metadata like timestamps.
 *
 * TODO: Update fields as API contracts are finalized.
 */
export interface ShowDTO {
  externalId: string
  title: string
  year: number
  imageUrl?: string
  summary?: string
  network?: string
  status?: string
}
