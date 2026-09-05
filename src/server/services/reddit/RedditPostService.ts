/**
 * Service responsible for creating episode discussion posts on Reddit
 * using the Devvit Reddit API client.
 *
 * All methods throw on failure so that ScheduleService's retry logic
 * (catching errors → incrementing retryCount → retrying/failed state)
 * can handle recovery.
 */
import {reddit as devvitReddit} from '@devvit/web/server'
import {RichTextBuilder} from '@devvit/reddit'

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
    artworkUrl?: string,
  ): Promise<string> {
    try {
      const {recordSuccess, recordFailure} = await import('../reddit/RedditHealth.ts')

      let post
      if (artworkUrl) {
        // Use RichTextBuilder to embed the artwork image at the top of the post.
        // Reddit's new Reddit does not render markdown ![alt](url) in self-posts.
        const richtext = new RichTextBuilder()
        richtext.paragraph(p => {
          p.image({mediaUrl: artworkUrl, caption: 'Episode Artwork'})
        })
        this.appendMarkdownToRichtext(richtext, body)
        post = await this.redditApiClient.submitPost({
          subredditName: subreddit,
          title,
          richtext,
          sendreplies: false,
        })
      } else {
        post = await this.redditApiClient.submitPost({
          subredditName: subreddit,
          title,
          text: body,
          sendreplies: false,
        })
      }
      void recordSuccess()
      return post.id
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const {recordFailure} = await import('../reddit/RedditHealth.ts')
      void recordFailure(message)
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
   * Append markdown-formatted body text to a RichTextBuilder, converting
   * markdown syntax to native Reddit rich text formatting.
   */
  private appendMarkdownToRichtext(richtext: RichTextBuilder, body: string): void {
    const lines = body.split('\n')
    let i = 0
    while (i < lines.length) {
      const line = lines[i]!

      // Blank line = paragraph break (skip)
      if (line.trim() === '') { i++; continue }

      // Horizontal rule: --- or *** or ___
      if (/^\s*[-*_]{3,}\s*$/.test(line)) {
        richtext.horizontalRule()
        i++
        continue
      }

      // Heading: # through ######
      const headingMatch = line.match(/^(#{1,6})\s+(.*)/)
      if (headingMatch) {
        const level = Math.min((headingMatch[1] ?? '').length, 6) as 1|2|3|4|5|6
        const headingText = headingMatch[2] ?? ''
        richtext.heading({level}, (h) => {
          h.rawText(this.stripMarkdownInline(headingText))
        })
        i++
        continue
      }

      // Blockquote: > line
      if (line.startsWith('>')) {
        const bqText = line.replace(/^>\s?/, '')
        richtext.blockQuote({}, (bq) => {
          bq.paragraph((p) => {
            this.appendInlineFormatting(p, bqText)
          })
        })
        i++
        continue
      }

      // Regular paragraph: collect consecutive non-blank, non-special lines
      const paraLines: string[] = []
      while (i < lines.length) {
        const li = lines[i]!
        if (li.trim() === '' ||
            /^\s*[-*_]{3,}\s*$/.test(li) ||
            li.startsWith('>') ||
            /^#{1,6}\s/.test(li)) {
          break
        }
        paraLines.push(li)
        i++
      }
      if (paraLines.length > 0) {
        const text = paraLines.join('\n')
        richtext.paragraph((p) => {
          this.appendInlineFormatting(p, text)
        })
      }
    }
  }

  /**
   * Strip markdown inline formatting from text (for headings where
   * we just want plain text).
   */
  private stripMarkdownInline(text: string): string {
    return text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/\*(.+?)\*/g, '$1')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/`(.+?)`/g, '$1')
  }

  /**
   * Append text with inline markdown formatting to a RichTextBuilder context.
   * Handles **bold**, *italic*, ~~strikethrough~~, `code`, >!spoiler!<,
   * and [text](url) links.
   */
  private appendInlineFormatting(
    ctx: {text: (opts: {text: string; formatting?: any[]}) => void; link: (opts: {url: string; text: string; formatting?: any[]}) => void},
    text: string,
  ): void {
    // Handle **[text](url)** — bold wrapping a link (may have whitespace)
    let work = text.replace(/\*\*\s*\[([^\]]+)\]\(([^)]+)\)\s*\*\*/g,
      (_m, linkText: string, url: string) => {
        ctx.link({url, text: linkText, formatting: [[1, 0, linkText.length]]})
        return '\x00LINK\x00'
      })
    // Handle *[text](url)* — italic wrapping a link
    work = work.replace(/\*\s*\[([^\]]+)\]\(([^)]+)\)\s*\*/g,
      (_m, linkText: string, url: string) => {
        ctx.link({url, text: linkText, formatting: [[2, 0, linkText.length]]})
        return '\x00LINK\x00'
      })

    // Split remaining text on [text](url) markdown links
    const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g
    let lastIdx = 0
    let m: RegExpExecArray | null
    while ((m = linkRe.exec(work)) !== null) {
      if (m.index > lastIdx) {
        this.emitFormattedText(ctx, work.slice(lastIdx, m.index))
      }
      ctx.link({url: m[2]!, text: m[1]!})
      lastIdx = m.index + m[0].length
    }
    if (lastIdx < work.length) {
      const remaining = work.slice(lastIdx)
      const cleaned = remaining.replace(/\x00LINK\x00/g, '')
      if (cleaned.trim()) this.emitFormattedText(ctx, cleaned)
    }
  }

  private emitFormattedText(
    ctx: {text: (opts: {text: string; formatting?: any[]}) => void},
    raw: string,
  ): void {
    const text = raw.replace(/\x00LINK\x00/g, '').trim()
    if (!text) return
    const formatting: [number, number, number][] = []
    let cleaned = ''
    let i = 0
    while (i < text.length) {
      if (text[i] === '>' && text[i + 1] === '!') {
        const end = text.indexOf('!<', i + 2)
        if (end !== -1) {
          formatting.push([8, cleaned.length, end - i - 2])
          cleaned += text.slice(i + 2, end)
          i = end + 2
          continue
        }
      }
      if (text[i] === '*' && text[i + 1] === '*') {
        const end = text.indexOf('**', i + 2)
        if (end !== -1) {
          formatting.push([1, cleaned.length, end - i - 2])
          cleaned += text.slice(i + 2, end)
          i = end + 2
          continue
        }
      }
      if (text[i] === '*' && text[i + 1] !== '*') {
        const end = text.indexOf('*', i + 1)
        if (end !== -1 && text[end - 1] !== '*') {
          formatting.push([2, cleaned.length, end - i - 1])
          cleaned += text.slice(i + 1, end)
          i = end + 1
          continue
        }
      }
      if (text[i] === '~' && text[i + 1] === '~') {
        const end = text.indexOf('~~', i + 2)
        if (end !== -1) {
          formatting.push([8, cleaned.length, end - i - 2])
          cleaned += text.slice(i + 2, end)
          i = end + 2
          continue
        }
      }
      if (text[i] === '`') {
        const end = text.indexOf('`', i + 1)
        if (end !== -1) {
          formatting.push([64, cleaned.length, end - i - 1])
          cleaned += text.slice(i + 1, end)
          i = end + 1
          continue
        }
      }
      cleaned += text[i]
      i++
    }
    if (!cleaned.trim()) return
    if (formatting.length > 0) {
      ctx.text({text: cleaned, formatting})
    } else {
      ctx.text({text: cleaned})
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
   * Remove the flair from a post.
   */
  async removePostFlair(
    subredditName: string,
    postId: string,
  ): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`
    try {
      await this.redditApiClient.removePostFlair(subredditName, fullPostId)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to remove flair from post ${postId}: ${message}`,
        'removePostFlair',
        code,
      )
    }
  }

  /**
   * Unsticky a post from Community Highlights.
   */
  async unstickyPost(postId: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`
    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      if (typeof (post as any).sticky === 'function') {
        await (post as any).sticky(false)
      } else {
        await this.redditApiClient.setStickyPost({
          postId: fullPostId,
          subredditName: post.subredditName,
          sticky: false,
        })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to unsticky post ${postId}: ${message}`,
        'unstickyPost',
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
   * Fetch engagement stats (score + comment count) for a single Reddit post.
   * Returns null if the post cannot be found or fetched.
   */
  async getPostEngagement(
    postId: string,
  ): Promise<{score: number; numberOfComments: number} | null> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      return {score: post.score, numberOfComments: post.numberOfComments}
    } catch {
      return null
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

  /**
   * Ensure that "Megathread" and "Event" post-flair templates exist in the
   * subreddit. If they already exist (matched by text), reuse them. Otherwise
   * create new ones with distinctive colors.
   *
   * Returns the flair template IDs so the caller can persist them in settings.
   */
  async ensureRequiredFlairs(
    subredditName: string,
  ): Promise<{megathreadId?: string; eventId?: string}> {
    let existing: Awaited<ReturnType<typeof this.redditApiClient.getPostFlairTemplates>> = []
    try {
      existing = await this.redditApiClient.getPostFlairTemplates(subredditName)
    } catch {
      // Flair listing may fail on private/new subs — best-effort
    }

    const findFlair = (text: string) =>
      existing.find(
        (f: {text?: string; id?: string}) => f.text?.toLowerCase() === text.toLowerCase(),
      )

    let megathreadId = findFlair('Megathread')?.id
    let eventId = findFlair('Event')?.id

    // Create Megathread flair if missing
    if (!megathreadId) {
      try {
        const flair = await this.redditApiClient.createPostFlairTemplate({
          subredditName,
          text: 'Megathread',
          backgroundColor: '#0079D3',
          textColor: 'light',
          allowableContent: 'text',
        })
        megathreadId = flair.id
        console.log(`[Flairs] Created "Megathread" flair: ${megathreadId}`)
      } catch (err) {
        console.warn(
          `[Flairs] Failed to create Megathread flair: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    // Create Event flair if missing
    if (!eventId) {
      try {
        const flair = await this.redditApiClient.createPostFlairTemplate({
          subredditName,
          text: 'Event',
          backgroundColor: '#FF4500',
          textColor: 'light',
          allowableContent: 'text',
        })
        eventId = flair.id
        console.log(`[Flairs] Created "Event" flair: ${eventId}`)
      } catch (err) {
        console.warn(
          `[Flairs] Failed to create Event flair: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    return {megathreadId, eventId}
  }
}
