/**
 * Formats the body content of episode discussion posts.
 * Generates Reddit markdown with episode info, show details, and discussion prompts.
 * Uses MarkdownFormatter for low-level rendering and dateUtils for timezone-aware dates.
 */

import type {EpisodeWithStatus} from '../../shared/api.ts'
import type {Episode} from '../../shared/models/Episode.ts'
import type {Show} from '../../shared/models/Show.ts'
import {decodeHtmlEntities} from '../../shared/utils/decodeHtmlEntities.ts'
import {formatDateInTimezone, formatTimeInTimezone} from '../utils/dateUtils.ts'

export class DiscussionFormatter {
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
    opts?: {
      previousPostUrl?: string
      hubUrl?: string
      timezone?: string
      /** When true, wrap the synopsis in `>!...!<` spoiler markup. */
      spoilerSynopsis?: boolean
      /** Franchise season override for the heading (e.g. "Season 2, Episode 2"). */
      seasonOverride?: number
      /** Episode artwork URL (e.g. from TVmaze or TVDB). */
      episodeArtworkUrl?: string
      /** Show artwork URL (e.g. from TVmaze or TVDB). */
      showArtworkUrl?: string
    },
  ): string {
    const sections: string[] = []
    // The subreddit's configured timezone is the fallback; the show's own
    // broadcast timezone wins so times read as the broadcaster intended
    // (e.g. "9:00 PM EDT" for US network shows, "6:00 PM GMT+8" for donghua).
    const timeZone = opts?.timezone ?? 'UTC'
    const displayTimeZone = show.timezone ?? timeZone

    // Heading — skip the default "Episode N" pattern since it adds nothing.
    // Placeholder titles (TBA, etc.) are always included in the body but
    // excluded from the title (TitleFormatter handles title exclusion separately).
    const headingParts = [
      `Season ${opts?.seasonOverride ?? episode.seasonNumber}, Episode ${episode.episodeNumber}`,
    ]
    const epTitle = episode.title?.trim()
    const isDefaultTitle = epTitle && /^\s*Episode\s+\d+\s*$/i.test(epTitle)
    if (epTitle && !isDefaultTitle)
      headingParts.push(`: ${decodeHtmlEntities(epTitle)}`)
    sections.push(`# ${headingParts.join('')}`, '')

    // Episode artwork — render as a Reddit markdown image
    const artworkUrl = opts?.episodeArtworkUrl ?? opts?.showArtworkUrl
    if (artworkUrl) {
      sections.push(`![Episode Artwork](${artworkUrl})`, '')
    }

    // Airdate — timezone-aware using the show's broadcast timezone when known.
    // Prefer the precise UTC instant for BOTH date and time so they stay
    // consistent and render correctly in the broadcast timezone.
    if (episode.airDate) {
      const dateStr = formatDateInTimezone(
        episode.airDateTimeUtc ?? episode.airDate,
        displayTimeZone,
      )
      const timeStr =
        episode.airTime || episode.airDateTimeUtc
          ? formatTimeInTimezone(
              episode.airDate,
              episode.airTime,
              displayTimeZone,
              episode.airDateTimeUtc,
            )
          : ''
      const timePart = timeStr ? ` at ${timeStr}` : ''
      sections.push(`**Airdate:** ${dateStr}${timePart}`, '')
    }

    // Network
    if (show.network) {
      sections.push(`**Network:** ${show.network}`, '')
    }

    // Studios (anime/donghua, when the provider supplies it)
    if (show.studios?.length) {
      sections.push(`**Studios:** ${show.studios.join(', ')}`, '')
    }

    // Producers (anime/donghua, when the provider supplies it)
    if (show.producers?.length) {
      sections.push(`**Producers:** ${show.producers.join(', ')}`, '')
    }

    // Writers & Directors (TVMaze, when the provider supplies it) — plain text
    if (show.writers?.length) {
      const label = show.writers.length > 1 ? 'Writers' : 'Writer'
      sections.push(`**${label}:** ${show.writers.join(', ')}`, '')
    }
    if (show.directors?.length) {
      const label = show.directors.length > 1 ? 'Directors' : 'Director'
      sections.push(`**${label}:** ${show.directors.join(', ')}`, '')
    }

    // Runtime in minutes (when the provider supplies it)
    if (episode.runtime) {
      sections.push(`**Runtime:** ${episode.runtime} minutes`, '')
    }

    // Watch / external links (AniList streaming platforms + external sites)
    // — deduped by URL so the same platform never appears twice.
    const watchLinks: {label: string; url: string}[] = []
    const seenUrls = new Set<string>()
    for (const l of [
      ...(show.streamingLinks ?? []),
      ...(show.externalLinks ?? []),
    ]) {
      if (!l?.url || seenUrls.has(l.url)) continue
      seenUrls.add(l.url)
      watchLinks.push(l)
    }
    if (watchLinks.length > 0) {
      const links = watchLinks
        .slice(0, 6)
        .map(l => `[${l.label}](${l.url})`)
        .join(' · ')
      sections.push(`**Watch:** ${links}`, '')
    }

    // Synopsis — inline bold label matching Airdate/Network style.
    // When spoilerSynopsis is on, wrap the text in Reddit's `>!...!<` markup so
    // it's hidden until the reader taps it.
    if (episode.summary || show.summary) {
      const rawSummary = episode.summary || show.summary || ''
      // Convert HTML line breaks and tags to plain text so the synopsis
      // renders cleanly in Reddit markdown.
      const summaryText = rawSummary
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<p[^>]*>/gi, '')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .trim()
      sections.push(
        opts?.spoilerSynopsis
          ? `**Synopsis:** >!${summaryText}!<`
          : `**Synopsis:** ${summaryText}`,
        '',
      )
    }

    // Episode Discussion Hub — the label itself is the clickable link
    if (opts?.hubUrl) {
      sections.push(`**[Episode Discussion Hub](${opts.hubUrl})**`, '')
    }

    // Previous episode link — the label itself is the clickable link
    if (opts?.previousPostUrl) {
      sections.push(`**[Previous Episode](${opts.previousPostUrl})**`, '')
    }

    sections.push('---', '')

    // Discussion thread copy
    const showTitleSeason = opts?.seasonOverride
      ? `${decodeHtmlEntities(show.title)} Season ${opts.seasonOverride}`
      : decodeHtmlEntities(show.title)
    sections.push(
      `Hello everyone, this is the discussion thread for episode ${episode.episodeNumber} of ${showTitleSeason}. Please do not post any spoilers for future episodes.`,
      '',
    )

    return sections.join('\n')
  }

  /**
   * Default body template used when no custom template is configured.
   * Uses {variable} syntax — same as the title template.
   */
  static readonly DEFAULT_BODY_TEMPLATE = [
    '# Season {season}, Episode {episode}{episodeTitle}',
    '',
    '{episodeArtwork}',
    '',
    '**Airdate:** {airdate} at {airtime}',
    '',
    '**Network:** {network}',
    '',
    '{studios}',
    '{producers}',
    '{writers}',
    '{directors}',
    '{runtime}',
    '{watchLinks}',
    '',
    '{synopsis}',
    '',
    '{hubLink}',
    '',
    '{previousLink}',
    '',
    '---',
    '',
    '{discussionPrompt}',
    '',
  ].join('\n')

  /**
   * Build the variable map for body template substitution.
   * Returns a Record<string, string> of all available variables.
   */
  buildBodyVars(
    episode: Episode,
    show: Show,
    opts?: {
      previousPostUrl?: string
      hubUrl?: string
      timezone?: string
      spoilerSynopsis?: boolean
      seasonOverride?: number
    },
  ): Record<string, string> {
    const timeZone = opts?.timezone ?? 'UTC'
    const displayTimeZone = show.timezone ?? timeZone

    // Heading
    const headingParts = [
      `Season ${opts?.seasonOverride ?? episode.seasonNumber}, Episode ${episode.episodeNumber}`,
    ]
    const epTitle = episode.title?.trim()
    const isDefaultTitle = epTitle && /^\s*Episode\s+\d+\s*$/i.test(epTitle)
    if (epTitle && !isDefaultTitle)
      headingParts.push(`: ${decodeHtmlEntities(epTitle)}`)
    const heading = headingParts.join('')

    // Airdate + time
    let airdate = ''
    let airtime = ''
    if (episode.airDate) {
      airdate = formatDateInTimezone(
        episode.airDateTimeUtc ?? episode.airDate,
        displayTimeZone,
      )
      if (episode.airTime || episode.airDateTimeUtc) {
        airtime = formatTimeInTimezone(
          episode.airDate,
          episode.airTime,
          displayTimeZone,
          episode.airDateTimeUtc,
        )
      }
    }

    // Studios
    const studios = show.studios?.length
      ? `**Studios:** ${show.studios.join(', ')}`
      : ''
    const producers = show.producers?.length
      ? `**Producers:** ${show.producers.join(', ')}`
      : ''
    const writers = show.writers?.length
      ? `**${show.writers.length > 1 ? 'Writers' : 'Writer'}:** ${show.writers.join(', ')}`
      : ''
    const directors = show.directors?.length
      ? `**${show.directors.length > 1 ? 'Directors' : 'Director'}:** ${show.directors.join(', ')}`
      : ''
    const runtime = episode.runtime
      ? `**Runtime:** ${episode.runtime} minutes`
      : ''

    // Watch links
    const watchLinks: {label: string; url: string}[] = []
    const seenUrls = new Set<string>()
    for (const l of [
      ...(show.streamingLinks ?? []),
      ...(show.externalLinks ?? []),
    ]) {
      if (!l?.url || seenUrls.has(l.url)) continue
      seenUrls.add(l.url)
      watchLinks.push(l)
    }
    const watchLinksStr =
      watchLinks.length > 0
        ? `**Watch:** ${watchLinks
            .slice(0, 6)
            .map(l => `[${l.label}](${l.url})`)
            .join(' · ')}`
        : ''

    // Synopsis
    let synopsis = ''
    const rawSummary = episode.summary || show.summary || ''
    if (rawSummary) {
      const summaryText = rawSummary
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<p[^>]*>/gi, '')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .trim()
      synopsis = opts?.spoilerSynopsis
        ? `**Synopsis:** >!${summaryText}!<`
        : `**Synopsis:** ${summaryText}`
    }

    // Hub + previous links
    const hubLink = opts?.hubUrl
      ? `**[Episode Discussion Hub](${opts.hubUrl})**`
      : ''
    const previousLink = opts?.previousPostUrl
      ? `**[Previous Episode](${opts.previousPostUrl})**`
      : ''

    // Discussion prompt
    const showTitleSeason = opts?.seasonOverride
      ? `${decodeHtmlEntities(show.title)} Season ${opts.seasonOverride}`
      : decodeHtmlEntities(show.title)
    const discussionPrompt = `Hello everyone, this is the discussion thread for episode ${episode.episodeNumber} of ${showTitleSeason}. Please do not post any spoilers for future episodes.`

    return {
      title: decodeHtmlEntities((show.title ?? '').trim()) || 'Show',
      season: String(opts?.seasonOverride ?? episode.seasonNumber),
      episode: String(episode.episodeNumber),
      episodeTitle:
        epTitle && !isDefaultTitle ? `: ${decodeHtmlEntities(epTitle)}` : '',
      year: show.year > 0 ? String(show.year) : '',
      network: show.network ?? '',
      airdate,
      airtime,
      heading,
      studios,
      producers,
      writers,
      directors,
      runtime,
      watchLinks: watchLinksStr,
      synopsis,
      hubLink,
      previousLink,
      discussionPrompt,
      // Artwork variables - set to empty string by default, populated later
      episodeArtwork: '',
      showArtwork: '',
    }
  }

  /**
   * Format a discussion body from a template string.
   * If the template is empty, falls back to formatDiscussionBody().
   *
   * Template variables:
   *   {title}           — Show title
   *   {season}          — Season number
   *   {episode}         — Episode number
   *   {episodeTitle}    — ": Episode Title" (with colon, or empty)
   *   {year}            — Show year
   *   {network}         — Network name
   *   {airdate}         — Formatted air date (e.g. "Friday, August 28, 2026")
   *   {airtime}         — Formatted air time (e.g. "12:00 PM EDT")
   *   {heading}         — Full heading (e.g. "Season 2, Episode 1: A Quiet Life")
   *   {studios}         — Studio names (markdown bold label)
   *   {producers}       — Producer names (markdown bold label)
   *   {writers}         — Writer names (markdown bold label)
   *   {directors}       — Director names (markdown bold label)
   *   {runtime}         — Runtime in minutes (markdown bold label)
   *   {watchLinks}      — Watch/streaming links (markdown)
   *   {synopsis}        — Episode synopsis (with optional spoiler markup)
   *   {hubLink}         — Discussion Hub link (markdown)
   *   {previousLink}    — Previous Episode link (markdown)
   *   {discussionPrompt} — Discussion thread copy
   */
  formatBodyFromTemplate(
    template: string,
    episode: Episode,
    show: Show,
    opts?: {
      previousPostUrl?: string
      hubUrl?: string
      timezone?: string
      spoilerSynopsis?: boolean
      seasonOverride?: number
      /** Episode artwork URL (e.g. from TVmaze or TVDB). */
      episodeArtworkUrl?: string
      /** Show artwork URL (e.g. from TVmaze or TVDB). */
      showArtworkUrl?: string
    },
  ): string {
    if (!template?.trim()) {
      return this.formatDiscussionBody(episode, show, opts)
    }
    const vars = this.buildBodyVars(episode, show, opts)
    // Add artwork variables
    if (opts?.episodeArtworkUrl) {
      vars.episodeArtwork = `![Episode Artwork](${opts.episodeArtworkUrl})`
    } else if (opts?.showArtworkUrl) {
      vars.episodeArtwork = `![Show Artwork](${opts.showArtworkUrl})`
    } else {
      vars.episodeArtwork = ''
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
   * Format a "Discussion Hub" post body — one post per show/season that lists
   * every episode with its air date and a link/status for its thread.
   *
   * The post TITLE carries the "«Show» | Episode Discussion Hub" header, so
   * the body intentionally does NOT repeat it (avoids a doubled title).
   * Statuses use plain text badges (Reddit post bodies are markdown-only, no
   * SVG/HTML), matching the legend:
   *   [Posted](url) — aired, thread live
   *   Scheduled       — upcoming, thread not yet created
   *   Pending         — aired/upcoming, thread queued but not yet posted
   *   Delayed         — air date moved later after scheduling
   *   Not covered     — aired before the show was tracked, no thread created
   *
   * @param episodes - Season episodes with their post status (sorted by episode number)
   * @param show     - The show the hub belongs to
   * @param opts     - timezone for air dates
   */
  formatHubBody(
    episodes: EpisodeWithStatus[],
    show: Show,
    opts: {
      timezone?: string
      spoilerSynopsis?: boolean
      isComplete?: boolean
      titleSeason?: number | null
    },
  ): string {
    // Show's broadcast timezone wins; subreddit timezone is the fallback.
    const timeZone = opts.timezone ?? 'UTC'
    const displayTimeZone = show.timezone ?? timeZone

    const rows = episodes
      .map(ep => {
        const airDateStr = ep.airDate
          ? formatDateInTimezone(
              ep.airDateTimeUtc ?? ep.airDate,
              displayTimeZone,
            )
          : 'TBA'
        let statusCell: string
        // The episode title itself carries the thread link when one exists:
        // on mobile the narrow Discussion column is easy to miss, so a small
        // "Thread" link went unnoticed. The whole title is a much bigger
        // tap target. Brackets in titles are escaped so the link stays valid.
        let titleCell = ep.title

        if (ep.redditPostId) {
          const cleanId = ep.redditPostId.startsWith('t3_')
            ? ep.redditPostId.slice(3)
            : ep.redditPostId
          titleCell = `[${ep.title.replace(/([\[\]])/g, '\\$1')}](https://reddit.com/comments/${cleanId})`
          statusCell = '✅'
        } else if (ep.isAired) {
          // Aired but no thread — "Not covered" when nothing was ever queued
          // (backfill off / cancelled / no post record), "Pending" when a post
          // is queued but hasn't gone live yet.
          const queued =
            ep.postStatus === 'pending' ||
            ep.postStatus === 'scheduled' ||
            ep.postStatus === 'posting' ||
            ep.postStatus === 'retrying'
          statusCell = queued ? '🕐 Pending' : '⏳ Not covered'
        } else {
          const timeStr =
            ep.airTime || ep.airDateTimeUtc
              ? formatTimeInTimezone(
                  ep.airDate,
                  ep.airTime,
                  displayTimeZone,
                  ep.airDateTimeUtc,
                )
              : ''
          // Delayed episodes (air date moved later after scheduling) get a
          // ⚠️ badge so readers/mods can see the schedule shift at a glance.
          const isDelayed =
            ep.delayed === true &&
            (ep.postStatus === 'pending' || ep.postStatus === 'scheduled')
          statusCell = isDelayed
            ? `⚠️ Delayed${timeStr ? ` — ${timeStr}` : ''}`
            : `🕐 Scheduled${timeStr ? ` — ${timeStr}` : ''}`
        }

        // Summary column — truncated so the hub table stays manageable, and
        // wrapped in `>!...!<` spoiler markup when spoilerSynopsis is enabled.
        const summaryText = ep.summary?.trim()
          ? ep.summary.trim().replace(/\s+/g, ' ').slice(0, 260)
          : '—'
        const summaryCell =
          opts.spoilerSynopsis && summaryText !== '—'
            ? `>!${summaryText}!<`
            : summaryText

        return `| ${ep.episodeNumber} | ${titleCell} | ${airDateStr} | ${summaryCell} | ${statusCell} |`
      })
      .join('\n')

    return [
      ...(opts.isComplete
        ? [
            '> ✅ **Show Complete** — all episodes have aired and this show is no longer actively tracked.',
            '',
          ]
        : []),
      `All episode discussion threads for **${decodeHtmlEntities(show.title)}${opts.titleSeason ? ` Season ${opts.titleSeason}` : ''}** in one place. Click an episode to jump to its thread.`,
      '',
      'This hub updates automatically as new episodes air. Bookmark this post for easy navigation all season.',
      '',
      '---',
      '',
      '| # | Episode | Air Date | Summary | Discussion |',
      '|---|---------|----------|---------|------------|',
      rows,
      '',
      '---',
      '',
      '**Legend:**',
      '- ✅ — aired, discussion thread live (click the episode title to open it)',
      '- 🕐 **Scheduled** — upcoming, thread not yet created',
      '- 🕐 **Pending** — aired or upcoming, thread queued but not yet posted',
      '- ⚠️ **Delayed** — air date moved later after scheduling',
      '- ⏳ **Not covered** — aired before this show was tracked, no thread was created',
      '',
      'Missing an episode or see an error above? Message the mods.',
      '',
      `*Powered and automatically maintained by [Episode Scheduler](https://developers.reddit.com/apps/episodescheduler)*`,
    ].join('\n')
  }
}
