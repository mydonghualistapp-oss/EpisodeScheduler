/**
 * Generates post titles using configurable templates.
 * Supports variables like {title}, {season}, {episode}, {year}, {network}.
 *
 * TODO: Implement template variable substitution.
 * TODO: Support per-show custom title templates.
 */
export class TitleFormatter {
  /** Generate a post title from a template string. */
  async formatTitle(template: string, episode: unknown, show: unknown): Promise<string> {
    // TODO: Replace {title} with show title
    // TODO: Replace {season} with season number
    // TODO: Replace {episode} with episode number
    // TODO: Replace {year} with show year
    // TODO: Replace {network} with network name
    throw new Error('Not implemented')
  }
}