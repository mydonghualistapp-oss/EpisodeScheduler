/**
 * Shared constants used across client and server.
 */

/** Default post title template. */
export const DEFAULT_TITLE_TEMPLATE =
  '[Episode Discussion] {title} S{season}E{episode}'

/** Default signed post offset in minutes relative to air time: positive = post
 *  before airing, negative = post after airing, 0 = at air time. */
export const DEFAULT_POST_LEAD_TIME_MINUTES = 0

/** Default interval between automatic episode-data syncs (in hours). */
export const DEFAULT_AUTO_SYNC_INTERVAL_HOURS = 6

/**
 * Minimum interval between provider getEpisodes() calls for the same show.
 * The cron fires every minute for posting/scheduling, but discovery (external
 * API calls) is throttled to this interval to avoid exhausting provider
 * rate limits. 15 min matches the original setInterval frequency.
 */
export const DISCOVERY_THROTTLE_INTERVAL_MINUTES = 15

/** Default interval between scheduling checks (in minutes). */
export const DEFAULT_SCHEDULE_CHECK_INTERVAL_MINUTES = 15

/** Maximum scheduling ticks allowed per check. */
export const MAX_POSTS_PER_TICK = 5

/** Maximum retry attempts for failed posts. */
export const MAX_POST_RETRIES = 3

/** App name slug used in Reddit context. */
export const APP_SLUG = 'episodescheduler'

/** External API base URL (placeholder for TVMaze). */
export const TVMAZE_BASE_URL = 'https://api.tvmaze.com'
