/**
 * Client-side utility functions.
 *
 * TODO: Add formatting helpers (date, number, text).
 * TODO: Add input validation helpers.
 */
export function formatEpisodeTitle(
  showTitle: string,
  season: number,
  episode: number,
): string {
  // TODO: Format using title template
  return `${showTitle} S${season}E${episode}`
}

export function isValidSeasonNumber(season: number): boolean {
  return Number.isInteger(season) && season > 0
}

export function isValidEpisodeNumber(episode: number): boolean {
  return Number.isInteger(episode) && episode > 0
}
