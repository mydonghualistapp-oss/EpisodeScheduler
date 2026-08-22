/**
 * Shared utilities for extracting provider-specific info from internal show IDs.
 *
 * Internal IDs follow the pattern "{provider}-{externalId}", e.g.:
 *   "tvmaze-355" → provider="tvmaze", externalId="355"
 *   "animeschedule-swallowed-star" → provider="animeschedule", externalId="swallowed-star"
 *   "simkl-3152178" → provider="simkl", externalId="3152178"
 *
 * Uses indexOf (first hyphen) because AnimeSchedule IDs contain internal hyphens.
 */

/** Extract the provider prefix from an internal show ID. */
export function providerPrefixFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  return idx > 0 ? showId.slice(0, idx) : showId
}

/** Extract the bare provider external ID (strip the prefix). */
export function extractExternalIdFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  if (idx < 0) return showId
  return showId.slice(idx + 1)
}
