/**
 * Generates post titles using configurable templates.
 * Supports variables like {title}, {season}, {episode}, {year}, {network}.
 *
 * Variables:
 *   {title}   — Show title (e.g., "Dark Matter")
 *   {season}  — Season number (e.g., "1")
 *   {episode} — Episode number (e.g., "193")
 *   {year}    — Show year (e.g., "2020")
 *   {network} — Network name (e.g., "Tencent Video")
 */
import type {Episode} from '../../shared/models/Episode.ts'
import type {Show} from '../../shared/models/Show.ts'
import {decodeHtmlEntities} from '../../shared/utils/decodeHtmlEntities.ts'

export class TitleFormatter {
  /** Default template used when none is configured. */
  readonly defaultTemplate =
    '{title} | S{season}E{episode} | Episode Discussion'

  /**
   * Generate a post title from a template string by substituting variables
   * with episode and show data. Unknown variables are left as-is.
   *
   * Variables:
   *   {title}        — Show title (e.g., "Shōgun")
   *   {season}       — Season number (e.g., "1")
   *   {episode}      — Episode number (e.g., "5")
   *   {episodeTitle} — Episode title quoted (e.g., "Broken to the Fist")
   *   {year}         — Show year (e.g., "2024")
   *   {network}      — Network name (e.g., "FX")
   *
   * @param seasonOverride Optional season number to render for {season}
   *   instead of the episode's real season (per-show franchise season override).
   */
  formatTitle(
    template: string,
    episode: Pick<Episode, 'seasonNumber' | 'episodeNumber' | 'title'>,
    show: Pick<Show, 'id' | 'title' | 'year' | 'network'>,
    seasonOverride?: number,
  ): string {
    const epTitle = episode.title
      ? decodeHtmlEntities(episode.title).trim()
      : ''
    // Placeholder titles (TBA, TBD, etc.) are excluded from the post TITLE only.
    // They are preserved in the body so the app can sync/update them once aired.
    // Exclude from title, keep in body.
    const isPlaceholderInTitle =
      !epTitle || /^\s*(TBA|TBD|TBC)\s*$/i.test(epTitle)
    const quotedTitle = isPlaceholderInTitle ? '' : ` "${epTitle}"`
    // If the show title is missing (corrupted tracked-show record), fall back
    // to the show id so {title} never renders as a literal placeholder.
    const showTitle =
      decodeHtmlEntities((show.title ?? '').trim()) || (show.id ?? 'Show')
    const vars: Record<string, string> = {
      title: showTitle,
      season: String(seasonOverride ?? episode.seasonNumber),
      episode: String(episode.episodeNumber),
      episodeTitle: quotedTitle,
      year: show.year > 0 ? String(show.year) : '',
      network: show.network ?? '',
    }

    return template.replace(
      /\{(\w+)\}/g,
      (_match: string, key: string): string => {
        const val = vars[key]
        return val !== undefined ? val : _match
      },
    )
  }

  /**
   * Convenience: format with the default template (no template string needed).
   */
  formatDefaultTitle(
    episode: Pick<Episode, 'seasonNumber' | 'episodeNumber' | 'title'>,
    show: Pick<Show, 'id' | 'title' | 'year' | 'network'>,
    seasonOverride?: number,
  ): string {
    return this.formatTitle(this.defaultTemplate, episode, show, seasonOverride)
  }
}
