/**
 * Decode common HTML entities and numeric character references in a string.
 *
 * Used to ensure show/episode titles are plain Unicode text before being
 * submitted to Reddit's API, which accepts raw text and does NOT decode
 * HTML entities. Without this, titles containing e.g. an apostrophe from
 * AniList's GraphQL API (which may return `&#039;`) are posted literally
 * as `&#039;` instead of `'`.
 */
export function decodeHtmlEntities(text: string): string {
  if (!text) return text

  return (
    text
      // Numeric character references: &#39; or &#x27;
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(
        /&#x([0-9a-fA-F]+);/g,
        (_, hex) => String.fromCharCode(parseInt(hex, 16)),
      )
      // Named character references (common subset)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
  )
}
