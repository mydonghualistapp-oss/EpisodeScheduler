/**
 * Service responsible for creating episode discussion posts on Reddit
 * using the Devvit Reddit API client.
 *
 * All methods throw on failure so that ScheduleService's retry logic
 * (catching errors → incrementing retryCount → retrying/failed state)
 * can handle recovery.
 */
import {reddit as devvitReddit} from '@devvit/web/server'

/**
 * Custom error type so ScheduleService can distinguish Reddit API failures
 * from programming errors if needed.
 */
export class RedditApiError extends Error {
  readonly operation: string
  readonly code: string | undefined

  constructor(message: string, operation: string, code?: string) {
    super(message)
    this.name = 'RedditApiError'
    this.operation = operation
    this.code = code
  }
}

/**
 * Minimal post content the edit dialog needs. Deliberately small — just the
 * fields the editor displays and lets the moderator modify.
 */
export interface RedditPostContent {
  /** Current title of the Reddit post. */
  title: string
  /** Current Reddit markdown body of the post. */
  body: string
}

export class RedditPostService {
  /** The Reddit API client (injectable for testing). */
  private redditApiClient: any

  /**
   * @param redditClient - Optional Reddit API client. Defaults to the global
   *                       `reddit` export from `@devvit/web/server`.
   *                       Pass a mock for unit testing.
   */
  constructor(redditClient?: any) {
    this.redditApiClient = redditClient ?? devvitReddit
  }

  /**
   * Create a new self-post (text discussion post) in a subreddit.
   *
   * Uses `reddit.submitPost` with a plain text body, suitable for
   * episode discussion threads. Returns the real `t3_` post ID.
   *
   * @throws {RedditApiError} on rate limits, permission issues, invalid subreddit
   */
  async createDiscussionPost(
    subreddit: string,
    title: string,
    body: string,
  ): Promise<string> {
    try {
      const post = await this.redditApiClient.submitPost({
        subredditName: subreddit,
        title,
        text: body,
        sendreplies: false,
      })
      return post.id
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // Map common Devvit API error patterns to a code
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to create post in r/${subreddit}: ${message}`,
        'createDiscussionPost',
        code,
      )
    }
  }

  /**
   * Set a post as sticky (pinned announcement) in a subreddit.
   *
   * The postId must be a full t3_ ID (e.g. `t3_abc123`).
   * If the postId is a bare ID without prefix, `t3_` is prepended.
   *
   * @throws {RedditApiError} if stickying fails
   */
  async setStickyPost(postId: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      // Devvit Post API: use .sticky() not .setSticky()
      // The Post object may not expose setSticky as a method; use the
      // underlying sticky setter if available.
      if (typeof (post as any).sticky === 'function') {
        await (post as any).sticky(true)
      } else {
        // Fall back to the Reddit API setPostFlair-style sticky call
        await this.redditApiClient.setStickyPost({
          postId: fullPostId,
          subredditName: post.subredditName,
          sticky: true,
        })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to sticky post ${postId}: ${message}`,
        'setStickyPost',
        code,
      )
    }
  }

  /**
   * Enable contest mode (randomized comment sort + hidden vote scores).
   *
   * @throws {RedditApiError} if the call fails
   */
  async setContestMode(postId: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      if (typeof (post as any).setContestMode === 'function') {
        await (post as any).setContestMode(true)
      } else {
        // Fall back to the Reddit API setPostFlair-style contest mode call
        await this.redditApiClient.setContestMode({
          postId: fullPostId,
          subredditName: post.subredditName,
          contestMode: true,
        })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to enable contest mode on ${postId}: ${message}`,
        'setContestMode',
        code,
      )
    }
  }

  /**
   * Lock a post (disables new comments). Used for auto-lock after N days.
   *
   * @throws {RedditApiError} if the call fails
   */
  async lockPost(postId: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      await post.lock()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to lock post ${postId}: ${message}`,
        'lockPost',
        code,
      )
    }
  }

  /**
   * Post a sticky moderator comment on the newly created discussion thread.
   *
   * Two-step process:
   * 1. `reddit.submitComment` to create the comment as the app
   * 2. `comment.distinguish(true)` to distinguish with sticky
   *
   * The postId must be a full t3_ ID (e.g. `t3_abc123`).
   * If the postId is a bare ID without prefix, `t3_` is prepended.
   *
   * @throws {RedditApiError} if the comment or stickying fails
   */
  async postStickyComment(postId: string, commentText: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const comment = await this.redditApiClient.submitComment({
        id: fullPostId as `t3_${string}` | `t1_${string}`,
        text: commentText,
        runAs: 'APP',
      })

      // Distinguish as moderator and make sticky
      await comment.distinguish(true)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to post sticky comment on ${postId}: ${message}`,
        'postStickyComment',
        code,
      )
    }
  }

  /**
   * Assign a flair to a post using a flair template ID.
   *
   * The subreddit name is resolved from the post itself by fetching
   * it first, then assigning the flair.
   *
   * @param postId - The post ID (with or without t3_ prefix)
   * @param flairTemplateId - The flair template ID to apply
   * @throws {RedditApiError} if the flair template ID is invalid or the call fails
   */
  async assignPostFlair(
    postId: string,
    flairTemplateId: string,
  ): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)

      await this.redditApiClient.setPostFlair({
        subredditName: post.subredditName,
        postId: fullPostId,
        flairTemplateId,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to assign flair ${flairTemplateId} to post ${postId}: ${message}`,
        'assignPostFlair',
        code,
      )
    }
  }

  /**
   * Fetch the current title and body of an existing Reddit post.
   *
   * This is the source of truth for the edit dialog: the ScheduledPost model
   * does NOT persist the post body, and the Reddit post may have been edited
   * manually since it was published — so we always read straight from Reddit
   * instead of regenerating content from episode/show data.
   *
   * @param postId - Reddit post ID (with or without t3_ prefix)
   * @throws {RedditApiError} if the post cannot be found or fetched
   */
  async getPostContent(postId: string): Promise<RedditPostContent> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      return {title: post.title ?? '', body: post.body ?? ''}
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to load post ${postId}: ${message}`,
        'getPostContent',
        code,
      )
    }
  }

  /**
   * Edit the body text of an existing post.
   *
   * @param postId - Reddit post ID (with or without t3_ prefix)
   * @param newBody - New post body in Reddit markdown
   * @param newTitle - Optional new title. Devvit's Reddit API (v0.13.9) only
   *   supports editing the body text via `Post.edit({text})` — the underlying
   *   `EditUserText` proto carries no title field and Reddit does not allow
   *   renaming an already-published post. A requested title change is therefore
   *   rejected with a clear `TITLE_EDIT_UNSUPPORTED` error BEFORE the body is
   *   mutated, so nothing is half-applied.
   * @throws {RedditApiError} if the post cannot be found or edited
   */
  async editPost(
    postId: string,
    newBody: string,
    newTitle?: string,
  ): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      if (
        newTitle !== undefined &&
        newTitle.trim() !== (post.title ?? '').trim()
      ) {
        throw new RedditApiError(
          'Reddit does not allow changing the title of an already-published post. The title change was not saved.',
          'editPost',
          'TITLE_EDIT_UNSUPPORTED',
        )
      }
      await post.edit({text: newBody})
    } catch (err) {
      if (err instanceof RedditApiError) throw err
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to edit post ${postId}: ${message}`,
        'editPost',
        code,
      )
    }
  }

  /**
   * Delete a previously created post (for rollback/cleanup).
   *
   * @throws {RedditApiError} if the post cannot be found or deleted
   */
  async deletePost(postId: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      await post.delete()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to delete post ${postId}: ${message}`,
        'deletePost',
        code,
      )
    }
  }

  /**
   * Attempt to infer a human-readable error code from the error message
   * returned by the Devvit Reddit API.
   */
  private inferErrorCode(message: string): string | undefined {
    const lower = message.toLowerCase()
    if (lower.includes('rate') && lower.includes('limit')) return 'RATE_LIMITED'
    if (lower.includes('forbidden') || lower.includes('permission'))
      return 'FORBIDDEN'
    if (lower.includes('not found') || lower.includes('404')) return 'NOT_FOUND'
    if (lower.includes('subreddit') && lower.includes('invalid'))
      return 'INVALID_SUBREDDIT'
    if (lower.includes('flair')) return 'FLAIR_ERROR'
    if (lower.includes('timeout') || lower.includes('timed out'))
      return 'TIMEOUT'
    return undefined
  }
}
