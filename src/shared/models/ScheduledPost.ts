/**
 * Represents a Reddit post that has been scheduled or already created
 * for a specific episode discussion thread.
 *
 * Lifecycle state machine:
 *
 *   Pending ──► Scheduled ──► Posting ──► Posted ──► Archived
 *                                    │
 *                                    ├──► Retrying ──► Failed
 *                                    │       │
 *                                    │       └──► Posting (retry loop)
 *                                    │
 *                                    └──► Cancelled (manual)
 */
export interface ScheduledPost {
  /** Unique identifier for this scheduled post record. */
  id: string

  /** The TrackedShow ID this post belongs to. */
  trackedShowId: string

  /** The Episode ID this post is for. */
  episodeId: string

  /** The Reddit post ID (t3_) once the post has been created. */
  redditPostId?: string

  /** Season number of the episode this post is for (used for deterministic
   *  due-order sorting so posts within a show are created episode-by-episode). */
  seasonNumber?: number

  /** Episode number of the episode this post is for. */
  episodeNumber?: number

  /** Hash of the last discussion body written to Reddit. The link-repair pass
   *  uses it to detect posts created before the hub/previous-thread existed
   *  (missing "Episode Discussion Hub" / "Previous Episode" links) without
   *  re-fetching every post body every tick. */
  bodyHash?: string

  /** The subreddit where the post was/will be submitted. */
  subreddit: string

  /** The title used for the Reddit post. */
  title: string

  /** ISO 8601 timestamp of when the post should be created. */
  scheduledAt: string

  /** ISO 8601 timestamp of when the post was actually created. */
  postedAt?: string

  /** Current status in the post lifecycle. */
  status: ScheduledPostStatus

  /** Error message if posting failed. */
  errorMessage?: string

  /** Number of times posting was attempted. */
  retryCount: number

  /** Maximum retries allowed before marking as failed. */
  maxRetries: number

  /** Whether the created thread should be in contest mode. */
  contestMode?: boolean

  /** Number of days after posting before the thread is auto-locked. null = never. */
  lockAfterDays?: number | null

  /** When this record was first saved. */
  createdAt: Date

  /** When this record was last updated. */
  updatedAt: Date
}

/**
 * The lifecycle status of a scheduled post.
 * Follows a state machine with retry capability.
 */
export type ScheduledPostStatus =
  | 'pending'        // Initial state — discovered but not yet scheduled
  | 'scheduled'      // Queued for posting at a specific time
  | 'posting'        // Currently being posted (in-flight)
  | 'posted'         // Successfully posted to Reddit
  | 'retrying'       // Posting failed, will retry
  | 'failed'         // Posting failed after exhausting retries
  | 'cancelled'      // Cancelled by user or admin
  | 'archived'       // Past post, kept for history