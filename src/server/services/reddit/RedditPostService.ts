/**
 * Service responsible for creating episode discussion posts on Reddit
 * using the Devvit Reddit API client.
 *
 * All methods throw on failure so that ScheduleService's retry logic
 * (catching errors → incrementing retryCount → retrying/failed state)
 * can handle recovery.
 */

import {RichTextBuilder} from '@devvit/reddit'
import {media as devvitMedia, reddit as devvitReddit} from '@devvit/web/server'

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

/** An image recovered from a post body's markdown serialization. */
export interface RecoveredImage {
  /** A Reddit CDN URL the body serialized the image with, when present. */
  url?: string
  /**
   * Reddit media id when the body serialized the bare Devvit form
   * (`![img](<mediaId> "caption")`) — no URL is available for those.
   */
  mediaId?: string
  caption?: string
}

/**
 * Re-uploads a pre-existing image so it can be safely embedded in a
 * rich-text document. Injectable for unit tests.
 */
export type MediaUploader = (src: {
  url?: string
  mediaId?: string
}) => Promise<string>

/** Base64 alphabet for the byte-level media upload fallback. */
const B64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Encode raw bytes as base64 without a Buffer/btoa dependency. */
function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1]! : 0
    const b2 = has2 ? bytes[i + 2]! : 0
    out += B64_ALPHABET[b0 >> 2]
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)]
    out += has1 ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '='
    out += has2 ? B64_ALPHABET[b2 & 63] : '='
  }
  return out
}

/** File extensions to probe when all we have is a media id. */
const MEDIA_ID_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp']

/**
 * Re-register an already-attached Reddit image as a FRESH media asset and
 * return the new embeddable mediaUrl.
 *
 * `p.image({mediaUrl})` only resolves for mediaUrls that came out of
 * `media.upload` in this app: Reddit's post pipeline never registers a URL
 * its own serialization produced (a signed `preview.redd.it/…` render URL
 * or a bare media id), and the attempt creates a media entry that never
 * completes — it serializes as `*Processing img <id>…*` and renders as the
 * black "image was probably deleted" placeholder below the real pictures
 * (the `4x7bg`/`llfi`, `q6vy` and `orxch` incidents).
 *
 * The reliable path is a byte round-trip: download the image ourselves
 * (valid post media serves at `https://i.redd.it/<mediaId>.<ext>`; signed
 * preview URLs also fetch) and hand Reddit the bytes as a data URL, which
 * `media.upload` registers and processes for sure. A URL upload is only the
 * last resort for sources we could not download ourselves. When the bytes
 * cannot be fetched at all (a never-processed entry — there is no image),
 * this throws so the caller drops the image instead of embedding a dead
 * placeholder.
 */
export async function reregisterMedia(src: {
  url?: string
  mediaId?: string
}): Promise<string> {
  const candidates: string[] = []
  if (src.mediaId) {
    for (const ext of MEDIA_ID_EXTENSIONS) {
      candidates.push(`https://i.redd.it/${src.mediaId}.${ext}`)
    }
  }
  if (src.url) candidates.push(src.url)

  let lastError = 'no source URL or media id'
  let fetchableUrl: string | undefined
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate)
      if (!res.ok) {
        lastError = `HTTP ${res.status} for ${candidate.slice(0, 60)}`
        continue
      }
      const contentType = res.headers.get('content-type') ?? ''
      if (!contentType.startsWith('image/')) {
        lastError = `not an image (${contentType || 'no content-type'}) from ${candidate.slice(0, 60)}`
        continue
      }
      fetchableUrl = candidate
      const bytes = new Uint8Array(await res.arrayBuffer())
      const mime = (contentType.split(';')[0] ?? 'image/jpeg').trim()
      const dataUrl = `data:${mime};base64,${bytesToBase64(bytes)}`
      const asset = await devvitMedia.upload({url: dataUrl, type: 'image'})
      return asset.mediaUrl
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }

  // Byte upload failed even though we downloaded the image (e.g. size), or
  // we never got bytes but have a URL: let Reddit ingest a URL directly.
  const ingestUrl = fetchableUrl ?? src.url
  if (ingestUrl) {
    try {
      const asset = await devvitMedia.upload({url: ingestUrl, type: 'image'})
      return asset.mediaUrl
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  throw new Error(`could not re-register media (${lastError})`)
}

/**
 * Normalize markdown that came back from Reddit before it is re-submitted
 * or shown in the editor.
 *
 * Reddit's richtext→markdown serialization (what `Post.body` returns for a
 * rich-text post) writes a bold link as `[\*\*Label\*\*](url)` — bold
 * *inside* the link label with escaped asterisks, since markdown can't nest
 * formatting in link text. Re-submitting that verbatim renders literal
 * asterisks on the post (the "**Episode Discussion Hub** shows asterisks"
 * report), so restore the canonical bold-wrapped form `**[Label](url)**`
 * that both Reddit's markdown renderer and the rich-text converter here
 * handle. Italic variants are unwrapped the same way, and 3+ asterisk runs
 * (`****…` from double-wrapped templates) collapse to `**`.
 */
export function normalizeRedditMarkdown(body: string): string {
  return body
    .replace(/\*{3,}/g, '**')
    .replace(/\[\\\*\\\*([^*\]]+)\\\*\\\*\]\(([^)\s]+)\)/g, '**[$1]($2)**')
    .replace(/\[\*\*([^*\]]+)\*\*\]\(([^)\s]+)\)/g, '**[$1]($2)**')
    .replace(/\[\\\*([^*\]]+)\\\*\]\(([^)\s]+)\)/g, '*[$1]($2)*')
    .replace(/\[\*([^*\]]+)\*\]\(([^)\s]+)\)/g, '*[$1]($2)*')
}

/**
 * Recover the images a rich-text post already carries from its markdown
 * serialization, and strip their lines from the body text.
 *
 * Reddit serializes rich-text image elements back to markdown in four
 * shapes, and an edit must re-embed all of them — dropping the element makes
 * Reddit garbage-collect the media, which then renders as a "probably
 * deleted" placeholder on the post:
 *   `![img](<mediaId> "caption")`     — Devvit `Post.body` form: what the
 *                                       edit dialog actually round-trips;
 *                                       the alt is a fixed "img" and the
 *                                       caption rides in the title
 *   `![Caption](https://i.redd.it/…)` — captioned image with a CDN URL
 *   `https://preview.redd.it/…?…`     — uncaptioned image as a bare line
 *   `*Processing img <id>…*`          — dead marker; nothing to recover,
 *                                       but the line must not stay as text
 * Only Reddit-hosted whole lines are touched — an image element always
 * serializes to a redd.it URL, while moderator-authored markdown images on
 * external hosts (and every ordinary link) are left in the body: re-embedding
 * an external URL can fail the whole edit.
 */
export function extractEmbeddedImages(body: string): {
  body: string
  images: RecoveredImage[]
} {
  const images: RecoveredImage[] = []
  const seen = new Set<string>()

  // Keep Reddit-hosted URLs exactly as Reddit serialized them. Post media is
  // served from SIGNED `preview.redd.it/...?...&s=<sig>` URLs; rewriting one
  // (e.g. to a bare `i.redd.it/<media-id>.jpg` with the signature stripped)
  // produces a dead reference, and re-embedding it renders as Reddit's
  // "image was probably deleted" black placeholder (the "black image below
  // the pictures" report). Dedupe by host+path only, so the same asset
  // serialized with different signatures (captioned line + bare line)
  // still collapses to a single embed.
  const pushUrl = (url: string, caption?: string): void => {
    let key = url
    try {
      const u = new URL(url)
      key = `${u.hostname}${u.pathname}`
    } catch {
      /* unparseable — fall back to the raw string as the key */
    }
    const id = mediaIdFromUrl(url)
    const idKey = id ? `id:${id}` : undefined
    if (seen.has(key) || (idKey && seen.has(idKey))) return
    seen.add(key)
    if (idKey) seen.add(idKey)
    images.push(caption ? {url, caption} : {url})
  }

  const pushMediaId = (mediaId: string, caption?: string): void => {
    const key = `id:${mediaId}`
    if (seen.has(key)) return
    seen.add(key)
    images.push(caption ? {mediaId, caption} : {mediaId})
  }

  // Pull the media id out of a Reddit CDN URL when there is one
  // (`<id>.jpg` or `<slug>-v0-<id>.jpg`), so the same asset serialized as
  // both a media id and a URL dedupes to one image.
  const mediaIdFromUrl = (url: string): string | undefined => {
    const path = (url.split('?')[0] ?? '').slice(
      (url.split('?')[0] ?? '').lastIndexOf('/') + 1,
    )
    const v0 = /-v0-([a-z0-9]+)\.[a-z0-9]+$/i.exec(path)
    if (v0?.[1]) return v0[1]
    const plain = /^([a-z0-9]{10,})\.[a-z0-9]+$/i.exec(path)
    return plain?.[1]
  }

  // Image elements Reddit re-serializes live on its own CDN — only those
  // are safe (and intended) to re-embed as RichText image elements.
  const isRedditHosted = (url: string): boolean => {
    try {
      const host = new URL(url).hostname
      return (
        host === 'i.redd.it' ||
        host === 'preview.redd.it' ||
        host === 'redd.it' ||
        host.endsWith('.redditmedia.com')
      )
    } catch {
      return false
    }
  }

  const out = body
    // Devvit `Post.body` image lines: `![img](<mediaId> "caption")` — the
    // form the edit dialog round-trips for rich-text images. The alt text is
    // Reddit's fixed "img" placeholder; the real caption rides in the title
    // (an explicit non-placeholder alt is honored when there is no title).
    .replace(
      /^!\[([^()\]]*)\]\(([a-z0-9]{8,})(?:\s+"([^"]*)")?\)[ \t]*\r?\n?/gm,
      (_m, alt: string, mediaId: string, title?: string) => {
        const caption = (title ?? alt).trim()
        const placeholder =
          caption.toLowerCase() === 'img' || caption.toLowerCase() === 'image'
        pushMediaId(mediaId, caption && !placeholder ? caption : undefined)
        return ''
      },
    )
    // Captioned image lines (`![Alt](url)`), any host.
    .replace(
      /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)[ \t]*\r?\n?/gm,
      (m, alt: string, url: string) => {
        if (!isRedditHosted(url)) return m // authored markdown — keep
        pushUrl(url, alt.trim() || undefined)
        return ''
      },
    )
    // The artwork line without its image bang (the markdown fallback
    // serialization older bodies carry — `artMatch` used to tolerate it).
    .replace(
      /^[ \t]*\[Episode Artwork\]\((https?:\/\/[^)\s]+)\)[ \t]*\r?\n?/gm,
      (m, url: string) => {
        if (!isRedditHosted(url)) return m // authored markdown — keep
        pushUrl(url, 'Episode Artwork')
        return ''
      },
    )
    // Bare Reddit-hosted image lines (uncaptioned rich-text images).
    .replace(
      /^[ \t]*(https?:\/\/(?:i\.redd\.it|preview\.redd\.it|www\.redditmedia\.com)\/\S+)[ \t]*\r?\n?/gm,
      (_m, url: string) => {
        pushUrl(url)
        return ''
      },
    )
    // Dead "Processing img" markers — drop the line entirely.
    .replace(/^[ \t]*\*Processing img [^*\n]*\*[ \t]*\r?\n?/gm, '')

  return {body: out.replace(/\n{3,}/g, '\n\n'), images}
}

export class RedditPostService {
  /** The Reddit API client (injectable for testing). */
  private redditApiClient: any

  /** Re-uploader for pre-existing media (injectable for testing). */
  private mediaUploader: MediaUploader

  /**
   * @param redditClient - Optional Reddit API client. Defaults to the global
   *                       `reddit` export from `@devvit/web/server`.
   *                       Pass a mock for unit testing.
   * @param mediaUploader - Optional re-uploader for pre-existing images
   *                       (URL or media id). Defaults to `reregisterMedia`
   *                       (byte round-trip via media.upload). Pass a mock for
   *                       unit testing.
   */
  constructor(
    redditClient?: any,
    mediaUploader: MediaUploader = reregisterMedia,
  ) {
    this.redditApiClient = redditClient ?? devvitReddit
    this.mediaUploader = mediaUploader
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
    spoiler = false,
    extraImageUrls: string[] = [],
  ): Promise<string> {
    try {
      const {recordSuccess} = await import('../reddit/RedditHealth.ts')

      // Normalize Reddit's own serialization artifacts (escaped bold in
      // link labels, 3+ asterisk runs from double-wrapped templates) so
      // neither renders as literal asterisks on the post.
      const normalizedBody = normalizeRedditMarkdown(body)

      let post
      if (artworkUrl || extraImageUrls.length > 0) {
        // Use RichTextBuilder to embed images at the top of the post.
        // Reddit's new Reddit does not render markdown ![alt](url) in self-posts.
        const richtext = new RichTextBuilder()
        if (artworkUrl) {
          richtext.paragraph(p => {
            p.image({mediaUrl: artworkUrl, caption: 'Episode Artwork'})
          })
        }
        // Per-show "Extra picture in every thread" — embedded below the artwork.
        for (const imageUrl of extraImageUrls) {
          richtext.paragraph(p => {
            p.image({mediaUrl: imageUrl})
          })
        }
        this.appendMarkdownToRichtext(richtext, normalizedBody)
        post = await this.redditApiClient.submitPost({
          subredditName: subreddit,
          title,
          richtext,
          sendreplies: false,
          spoiler,
        })
      } else {
        post = await this.redditApiClient.submitPost({
          subredditName: subreddit,
          title,
          text: normalizedBody,
          sendreplies: false,
          spoiler,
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
  private appendMarkdownToRichtext(
    richtext: RichTextBuilder,
    body: string,
  ): void {
    const lines = body.split('\n')
    let i = 0
    while (i < lines.length) {
      const line = lines[i]!

      // Blank line = paragraph break (skip)
      if (line.trim() === '') {
        i++
        continue
      }

      // Horizontal rule: --- or *** or ___
      if (/^\s*[-*_]{3,}\s*$/.test(line)) {
        richtext.horizontalRule()
        i++
        continue
      }

      // Heading: # through ######
      const headingMatch = line.match(/^(#{1,6})\s+(.*)/)
      if (headingMatch) {
        const level = Math.min((headingMatch[1] ?? '').length, 6) as
          | 1
          | 2
          | 3
          | 4
          | 5
          | 6
        const headingText = headingMatch[2] ?? ''
        richtext.heading({level}, h => {
          h.rawText(this.stripMarkdownInline(headingText))
        })
        i++
        continue
      }

      // Blockquote: > line. A line starting with >! is a spoiler, NOT a
      // quote — without this exclusion the spoiler markers get eaten by the
      // blockquote branch and render as literal "!text!<".
      if (line.startsWith('>') && !line.startsWith('>!')) {
        const bqText = line.replace(/^>\s?/, '')
        richtext.blockQuote({}, bq => {
          bq.paragraph(p => {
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
        if (
          li.trim() === '' ||
          /^\s*[-*_]{3,}\s*$/.test(li) ||
          (li.startsWith('>') && !li.startsWith('>!')) ||
          /^#{1,6}\s/.test(li)
        ) {
          break
        }
        paraLines.push(li)
        i++
      }
      if (paraLines.length > 0) {
        const text = paraLines.join('\n')
        richtext.paragraph(p => {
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
      .replace(/>!(.+?)!</g, '$1')
      .replace(/`(.+?)`/g, '$1')
  }

  /**
   * Append text with inline markdown formatting to a RichTextBuilder context.
   * Handles **bold**, *italic*, ~~strikethrough~~, `code`, >!spoiler!<,
   * and [text](url) links.
   */
  private appendInlineFormatting(
    ctx: {
      text: (opts: {text: string; formatting?: any[]}) => void
      link: (opts: {url: string; text: string; formatting?: any[]}) => void
      spoiler?: (
        cb: (s: {
          text: (opts: {text: string; formatting?: any[]}) => void
        }) => void,
      ) => void
    },
    text: string,
  ): void {
    // Handle **[text](url)** — bold wrapping a link (may have whitespace)
    let work = text.replace(
      /\*\*\s*\[([^\]]+)\]\(([^)]+)\)\s*\*\*/g,
      (_m, linkText: string, url: string) => {
        ctx.link({url, text: linkText, formatting: [[1, 0, linkText.length]]})
        return '\x00LINK\x00'
      },
    )
    // Handle *[text](url)* — italic wrapping a link
    work = work.replace(
      /\*\s*\[([^\]]+)\]\(([^)]+)\)\s*\*/g,
      (_m, linkText: string, url: string) => {
        ctx.link({url, text: linkText, formatting: [[2, 0, linkText.length]]})
        return '\x00LINK\x00'
      },
    )

    // Split remaining text on [text](url) markdown links
    const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g
    let lastIdx = 0
    let match = linkRe.exec(work)
    while (match !== null) {
      if (match.index > lastIdx) {
        this.emitFormattedText(ctx, work.slice(lastIdx, match.index))
      }
      ctx.link({url: match[2]!, text: match[1]!})
      lastIdx = match.index + match[0].length
      match = linkRe.exec(work)
    }
    if (lastIdx < work.length) {
      const remaining = work.slice(lastIdx)
      const cleaned = remaining.split('\x00LINK\x00').join('')
      if (cleaned.trim()) this.emitFormattedText(ctx, cleaned)
    }
  }

  private emitFormattedText(
    ctx: {
      text: (opts: {text: string; formatting?: any[]}) => void
      spoiler?: (
        cb: (s: {
          text: (opts: {text: string; formatting?: any[]}) => void
        }) => void,
      ) => void
    },
    raw: string,
  ): void {
    const text = raw.split('\x00LINK\x00').join('').trim()
    if (!text) return

    // >!spoiler!< is NOT a formatting flag — Reddit's FormattingFlag enum
    // has no spoiler bit (8 is strikethrough, which made spoiler text render
    // crossed-out instead of hidden). Spoilers are a dedicated `spoilertext`
    // element, emitted via ctx.spoiler(). Segment the text and emit each
    // spoiler span as its own element; everything else keeps inline flags.
    if (text.includes('>!')) {
      let pos = 0
      while (pos < text.length) {
        const start = text.indexOf('>!', pos)
        if (start === -1) {
          this.emitFormattedRuns(ctx, text.slice(pos))
          return
        }
        const end = text.indexOf('!<', start + 2)
        if (end === -1) {
          // Unterminated spoiler marker — emit the rest as plain runs.
          this.emitFormattedRuns(ctx, text.slice(pos))
          return
        }
        if (start > pos) this.emitFormattedRuns(ctx, text.slice(pos, start))
        const inner = text.slice(start + 2, end)
        if (inner) {
          if (ctx.spoiler) {
            ctx.spoiler(s => {
              this.emitFormattedRuns(s, inner)
            })
          } else {
            // Context can't hold a spoiler element (e.g. heading) — plain text.
            this.emitFormattedRuns(ctx, inner)
          }
        }
        pos = end + 2
      }
      return
    }

    this.emitFormattedRuns(ctx, text)
  }

  /**
   * Emit a single text run with inline formatting flags (bold, italic,
   * strikethrough, monospace). Spoiler spans must be handled by the caller —
   * they are elements, not flags.
   */
  private emitFormattedRuns(
    ctx: {text: (opts: {text: string; formatting?: any[]}) => void},
    raw: string,
  ): void {
    const text = raw.split('\x00LINK\x00').join('').trim()
    if (!text) return
    const formatting: [number, number, number][] = []
    let cleaned = ''
    let i = 0
    while (i < text.length) {
      if (text[i] === '*' && text[i + 1] === '*') {
        const end = text.indexOf('**', i + 2)
        if (end === i + 2) {
          // Empty pair inside a longer run (e.g. `****` from a template that
          // double-wrapped an already-bold variable). Advance one asterisk so
          // the remaining run re-pairs with the real closing `**` — never
          // emit a zero-length range (Reddit drops the node's flags for it).
          i += 1
          continue
        }
        if (end !== -1) {
          formatting.push([1, cleaned.length, end - i - 2])
          cleaned += text.slice(i + 2, end)
          i = end + 2
          continue
        }
        // Unpaired `**` — malformed bold that Reddit would render as literal
        // asterisks ("**Synopsis:**" on the post). Template-generated bodies
        // only produce this from double-wrapping, so consume the marker.
        i += 2
        continue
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
        if (end !== -1 && end > i + 2) {
          formatting.push([8, cleaned.length, end - i - 2])
          cleaned += text.slice(i + 2, end)
          i = end + 2
          continue
        }
        if (end === i + 2) {
          // Empty pair inside a longer run — same re-pairing rule as `**`.
          i += 1
          continue
        }
        // Unpaired ~~ — fall through and emit the tildes literally.
      }
      if (text[i] === '`') {
        const end = text.indexOf('`', i + 1)
        if (end !== -1 && end > i + 1) {
          formatting.push([64, cleaned.length, end - i - 1])
          cleaned += text.slice(i + 1, end)
          i = end + 1
          continue
        }
        if (end === i + 1) {
          // Empty code span — consume silently (no zero-length flags).
          i += 1
          continue
        }
      }
      cleaned += text[i]
      i++
    }
    if (!cleaned.trim()) return
    if (formatting.length > 0) {
      // Reddit's renderer literalizes a formatting range that ends exactly at
      // the end of its text node: a lone bold label (`**Synopsis:**` →
      // t="Synopsis:" with range [1,0,9]) came back as literal "**Synopsis:**"
      // on the post, while the same range inside a longer node ("Airdate: …")
      // rendered bold. Pad the node with an unformatted trailing space so
      // every range stays strictly inside the node — the space also restores
      // the markdown gap before an immediately following `>!spoiler!<`.
      if (
        formatting.some(([, offset, len]) => offset + len === cleaned.length)
      ) {
        cleaned += ' '
      }
      ctx.text({text: cleaned, formatting})
    } else {
      ctx.text({text: cleaned})
    }
  }

  /**
   * Pin a post to Community Highlights (a "sticky") in a subreddit.
   *
   * Uses the Devvit highlight API (0.14.7+): `Post.highlight()` adds the post
   * to Community Highlights, after which the post is moved into the requested
   * display slot via `Subreddit.reorderHighlightedPosts()`. The legacy
   * `Post.sticky(slot)` call only added a post to the highlights; the newest
   * thread did not reliably take the top spot.
   *
   * `highlightUntil` lets Reddit expire the highlight itself; the scheduler's
   * lifecycle pass still runs as the authoritative cleanup (it also reverts
   * legacy Event flairs).
   *
   * Positioning is best-effort: if the reorder fails, the post stays
   * highlighted (just in a different slot) — that is logged, not thrown.
   *
   * The postId must be a full t3_ ID (e.g. `t3_abc123`).
   * If the postId is a bare ID without prefix, `t3_` is prepended.
   *
   * @param position - Community Highlight slot (1-4). Defaults to 1 (top).
   * @throws {RedditApiError} if highlighting fails
   */
  async setStickyPost(
    postId: string,
    position: 1 | 2 | 3 | 4 = 1,
    highlightUntil?: Date,
  ): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      await post.highlight(highlightUntil ? {highlightUntil} : undefined)
      try {
        await this.moveHighlightToSlot(post.subredditId, fullPostId, position)
      } catch (err) {
        console.warn(
          `[RedditPostService] Highlight reorder to slot ${position} failed ` +
            `for ${fullPostId} (post stays highlighted): ` +
            (err instanceof Error ? err.message : String(err)),
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to highlight post ${postId}: ${message}`,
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
  async removePostFlair(subredditName: string, postId: string): Promise<void> {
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
   * Remove a post from Community Highlights (unsticky).
   *
   * Uses the Devvit `Post.unhighlight()` method (0.14.7+), which is a no-op
   * when the post is not highlighted. The pre-0.14.7 implementation called
   * `Post.unsticky()`; before that it called `sticky(false)`, which sent
   * `{state: true}` and re-pinned the post instead of removing it.
   */
  async unstickyPost(postId: string): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`
    try {
      const post = await this.redditApiClient.getPostById(fullPostId)
      await post.unhighlight()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = this.inferErrorCode(message)
      throw new RedditApiError(
        `Failed to unhighlight post ${postId}: ${message}`,
        'unstickyPost',
        code,
      )
    }
  }

  /** Move an already-highlighted post into `slot` (1-based) of the
   *  subreddit's highlight order. The requested slot is clamped to the end of
   *  the list when the post would land past it. */
  private async moveHighlightToSlot(
    subredditId: `t5_${string}`,
    fullPostId: `t3_${string}`,
    slot: 1 | 2 | 3 | 4,
  ): Promise<void> {
    const subreddit = await this.redditApiClient.getSubredditById(subredditId)
    if (!subreddit) return
    const current: `t3_${string}`[] = (
      await subreddit.getHighlightedPosts()
    ).map((info: {postId: `t3_${string}`}) => info.postId)
    const rest = current.filter((id: `t3_${string}`) => id !== fullPostId)
    const target = Math.max(0, Math.min(slot - 1, rest.length))
    const ordered = [
      ...rest.slice(0, target),
      fullPostId,
      ...rest.slice(target),
    ]
    if (ordered.some((id, index) => id !== current[index])) {
      await subreddit.reorderHighlightedPosts(ordered)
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
      // Normalize Reddit's serialization so the editor shows (and the next
      // save round-trips) clean markdown instead of `[\*\*Label\*\*](url)`.
      return {
        title: post.title ?? '',
        body: normalizeRedditMarkdown(post.body ?? ''),
      }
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
   * @param newTitle - Optional new title. Reddit does not allow renaming an
   *   already-published post, so a requested title change is rejected with a
   *   clear `TITLE_EDIT_UNSUPPORTED` error BEFORE the body is mutated, so
   *   nothing is half-applied.
   * @param images - Optional pictures to embed at the top of the post (e.g.
   *   the preserved episode artwork plus a moderator-added image). When
   *   provided the body is submitted as a rich-text document; otherwise the
   *   plain markdown text edit is used (the historical behavior). Entries
   *   recovered from the post's own markdown serialization MUST NOT be marked    *   `fresh` — Reddit never re-registers such URLs or bare media ids as
   *   media, so editPost re-uploads them first (see `reregisterMedia`); only
   *   URLs this request just produced via `media.upload` should set
   *   `fresh: true`.
   * @throws {RedditApiError} if the post cannot be found or edited
   */
  async editPost(
    postId: string,
    newBody: string,
    newTitle?: string,
    images?: {
      url?: string
      mediaId?: string
      caption?: string
      fresh?: boolean
    }[],
  ): Promise<void> {
    const fullPostId = (
      postId.startsWith('t3_') ? postId : `t3_${postId}`
    ) as `t3_${string}`

    // Same normalization as createDiscussionPost — the edit dialog hands
    // back Reddit's own serialization, which carries escaped bold inside
    // link labels (`[\*\*Label\*\*](url)`) that would otherwise render as
    // literal asterisks on the post.
    const normalizedBody = normalizeRedditMarkdown(newBody)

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
      if (images && images.length > 0) {
        // Rich-text edit: embed each image, then the body content.
        // (Post.edit accepts either markdown text or a richtext document.)
        const richtext = new RichTextBuilder()
        let embedded = 0
        for (const image of images) {
          // A pre-existing post-media reference (URL or bare media id) cannot
          // be re-embedded directly — Reddit never registers it and the post
          // renders a dead black placeholder (see reregisterMedia). Callers
          // mark URLs this request just uploaded as `fresh` so they embed as-is.
          let embedUrl: string
          if (image.fresh && image.url) {
            embedUrl = image.url
          } else {
            try {
              embedUrl = await this.mediaUploader({
                url: image.url,
                mediaId: image.mediaId,
              })
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              console.warn(
                `[RedditPostService] Dropping image that could not be re-uploaded: ${msg}`,
              )
              continue
            }
          }
          const opts: {mediaUrl: string; caption?: string} = {
            mediaUrl: embedUrl,
          }
          if (image.caption) opts.caption = image.caption
          richtext.paragraph(p => {
            p.image(opts)
          })
          embedded++
        }
        this.appendMarkdownToRichtext(richtext, normalizedBody)
        if (embedded === 0) {
          // Every image failed to re-register — submit as plain markdown
          // instead of a rich-text document with no figures, so the body
          // (whose image lines were already stripped) saves cleanly.
          await post.edit({text: normalizedBody})
        } else {
          await post.edit({richtext})
        }
      } else {
        await post.edit({text: normalizedBody})
      }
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
}
