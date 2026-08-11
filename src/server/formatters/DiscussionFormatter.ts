/**
 * Formats the body content of episode discussion posts.
 * Generates Reddit markdown with episode info, show details, and discussion prompts.
 * Uses MarkdownFormatter for low-level rendering and dateUtils for timezone-aware dates.
 */
import type {Episode} from '../../shared/models/Episode.ts'
import type {Show} from '../../shared/models/Show.ts'
import {MarkdownFormatter} from './MarkdownFormatter.ts'
import {formatDateInTimezone, formatTimeInTimezone} from '../utils/dateUtils.ts'

export class DiscussionFormatter {
  private md = new MarkdownFormatter()

  /**
   * Generate the full Reddit markdown body for an episode discussion post.
   *
   * @param episode - The episode being discussed
   * @param show - The show the episode belongs to
   * @param opts - Optional settings: previous post URL, hub URL, timezone (default: "UTC")
   *
   * Format:
   *   Season 1, Episode 5: Broken to the Fist
   *   **Airdate:** Monday, March 19, 2024 at 9:00 PM EDT
   *   **Network:** FX
   *   **Synopsis:** ...
   *   ---
   */
  formatDiscussionBody(
    episode: Episode,
    show: Show,
    opts?: {previousPostUrl?: string; hubUrl?: string; timezone?: string},
  ): string {
    const sections: string[] = []
    const timeZone = opts?.timezone ?? 'UTC'

    // Heading
    const headingParts = [`Season ${episode.seasonNumber}, Episode ${episode.episodeNumber}`]
    if (episode.title) headingParts.push(`: ${episode.title}`)
    sections.push(`# ${headingParts.join('')}`, '')

    // Airdate — timezone-aware using the subreddit's configured timezone
    if (episode.airDate) {
      const dateStr = formatDateInTimezone(episode.airDate, timeZone)
      const timeStr = episode.airTime
        ? formatTimeInTimezone(episode.airDate, episode.airTime, timeZone)
        : ''
      const timePart = timeStr ? ` at ${timeStr}` : ''
      sections.push(`**Airdate:** ${dateStr}${timePart}`, '')
    }

    // Network
    if (show.network) {
      sections.push(`**Network:** ${show.network}`, '')
    }

    // Synopsis — inline bold label matching Airdate/Network style
    if (episode.summary || show.summary) {
      sections.push(`**Synopsis:** ${episode.summary || show.summary || ''}`, '')
    }

    // Episode Discussion Hub
    if (opts?.hubUrl) {
      sections.push(`**Episode Discussion Hub:** ${opts.hubUrl}`, '')
    }

    // Previous episode link
    if (opts?.previousPostUrl) {
      sections.push(`**Previous Episode:** ${opts.previousPostUrl}`, '')
    }

    sections.push('---', '')

    // Discussion thread copy
    sections.push(
      `Hello everyone, this is the discussion thread for episode ${episode.episodeNumber} of ${show.title}. Please do not post any spoilers for future episodes.`,
      '',
    )

    return sections.join('\n')
  }

  /**
   * Format a readable date string (legacy — prefers timezone-aware version above).
   */
  private formatDate(iso: string): string {
    try {
      return new Date(iso).toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    } catch {
      return iso
    }
  }
}