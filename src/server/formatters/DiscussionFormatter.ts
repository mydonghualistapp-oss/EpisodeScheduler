/**
 * Formats the body content of episode discussion posts.
 * Generates markdown with episode info, show details, and discussion prompts.
 *
 * TODO: Implement template rendering with episode/show data.
 * TODO: Support custom templates per subreddit.
 */
export class DiscussionFormatter {
  /** Generate the full markdown body for an episode discussion post. */
  async formatDiscussionBody(episode: unknown, show: unknown): Promise<string> {
    // TODO: Render markdown with episode details
    // TODO: Include season/episode number, title, air date, summary
    // TODO: Include link to external show page
    throw new Error('Not implemented')
  }

  /** Generate a summary sidebar/blurb for a show. */
  async formatShowSummary(show: unknown): Promise<string> {
    // TODO: Render compact show summary for sidebar widgets
    throw new Error('Not implemented')
  }
}