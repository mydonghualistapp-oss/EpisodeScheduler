/**
 * Data Transfer Object for scheduling data sent between client and server.
 *
 * TODO: Update fields as API contracts are finalized.
 */
export interface TrackedShowDTO {
  id: string
  showId: string
  subreddit: string
  isActive: boolean
  titleTemplate?: string
  postLeadTimeMinutes: number
}

export interface ScheduledPostDTO {
  id: string
  trackedShowId: string
  episodeId: string
  redditPostId?: string
  title: string
  scheduledAt: string
  postedAt?: string
  status: string
}
