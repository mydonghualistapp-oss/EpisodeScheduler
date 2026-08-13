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

export class TitleFormatter {
  /** Default template used when none is configured. */
  readonly defaultTemplate = '{title} | S{season}E{episode} | Episode Discussion'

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
   */
  formatTitle(template: string, episode: Pick<Episode, 'seasonNumber' | 'episodeNumber' | 'title'>, show: Pick<Show, 'id' | 'title' | 'year' | 'network'>): string {
    const quotedTitle = episode.title ? ` "${episode.title}"` : ''
    // If the show title is missing (corrupted tracked-show record), fall back
    // to the show id so {title} never renders as a literal placeholder.
    const showTitle = (show.title ?? '').trim() || (show.id ?? 'Show')
    const vars: Record<string, string> = {
      title: showTitle,
      season: String(episode.seasonNumber),
      episode: String(episode.episodeNumber),
      episodeTitle: quotedTitle,
      year: show.year > 0 ? String(show.year) : '',
      network: show.network ?? '',
    }

    return template.replace(/\{(\w+)\}/g, (_match: string, key: string): string => {
      const val = vars[key]
      return val !== undefined ? val : _match
    })
  }

  /**
   * Convenience: format with the default template (no template string needed).
   */
  formatDefaultTitle(episode: Pick<Episode, 'seasonNumber' | 'episodeNumber' | 'title'>, show: Pick<Show, 'id' | 'title' | 'year' | 'network'>): string {
    return this.formatTitle(this.defaultTemplate, episode, show)
  }
}