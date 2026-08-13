/**
 * The lifecycle status of a scheduled Reddit post.
 * Follows the state machine defined in ScheduledPost model.
 * Using const object pattern for erasable syntax compatibility.
 */
export const PostStatus = {
  Pending: 'pending',
  Scheduled: 'scheduled',
  Posting: 'posting',
  Posted: 'posted',
  Retrying: 'retrying',
  Failed: 'failed',
  Cancelled: 'cancelled',
  Archived: 'archived',
} as const

export type PostStatus = (typeof PostStatus)[keyof typeof PostStatus]
