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

/**
 * Discovery cadence — how often one provider call may be spent checking a show
 * for newly added episodes. Independent of the calendar cache TTL: the calendar
 * stays the primary schedule source, but discovery no longer waits for
 * `calendar:{showId}` to expire before it can see a new episode.
 *
 * Window around an air instant (either side) that counts as "airing": inside
 * it discovery uses the fast cadence, because an episode listed late still has
 * a chance of getting its thread.
 */
export const DISCOVERY_URGENT_WINDOW_HOURS = 3

/** Cadence inside the urgent air window. */
export const DISCOVERY_PROBE_FAST_MINUTES = 15

/** How far ahead an episode counts as "upcoming" for the standard cadence. */
export const DISCOVERY_UPCOMING_HORIZON_HOURS = 24 * 7

/** Cadence while an episode is inside the upcoming horizon. */
export const DISCOVERY_PROBE_STANDARD_MINUTES = 30

/** Cadence when nothing is scheduled soon — matches the calendar TTL so dormant
 *  shows are not polled. */
export const DISCOVERY_PROBE_IDLE_MINUTES = 360

/** Cheap reopen check for completed shows (the provider may add episodes to a
 *  season that already finished). */
export const DISCOVERY_COMPLETE_RECHECK_HOURS = 24

/** Window in which an already-aired episode discovered late still gets its
 *  discussion thread (posted immediately, never pinned). Anything older stays
 *  "aired, no post". */
export const LATE_DISCOVERY_WINDOW_HOURS = 12

/** Maximum provider-speaking discovery checks per scheduler tick. TVMaze allows
 *  roughly 20 requests per 10 seconds; four checks a minute leaves ample
 *  headroom, and the cap stops a cold start from bursting at every show. */
export const MAX_DISCOVERY_CHECKS_PER_TICK = 4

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
