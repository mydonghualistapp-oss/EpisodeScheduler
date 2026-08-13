/**
 * Cross-provider AniList link enrichment.
 *
 * AniList is the best source for official/streaming links (Tencent Video,
 * WeTV, Bilibili, Weibo, official site, …), but shows tracked from other
 * providers (SIMKL, AnimeSchedule, TVMaze) never carry them. This matches the
 * tracked show against AniList by title and merges ONLY the missing pieces —
 * externalLinks + streamingLinks, plus summary/timezone if still absent.
 * The original show record (id/externalId/source) is preserved.
 *
 * Never throws. Returns true when the show record changed so the caller
 * persists it. Throttling is the caller's responsibility.
 */
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'

export async function enrichShowLinksFromAniList(
  trackedShow: TrackedShow,
): Promise<boolean> {
  const show = trackedShow.show
  const hasLinks =
    (show.externalLinks?.length ?? 0) > 0 ||
    (show.streamingLinks?.length ?? 0) > 0
  if (hasLinks) return false
  const showTitle = show.title?.trim()
  if (!showTitle) return false

  const provider = providerRegistry.getProvider('AniList')
  if (!provider) return false

  try {
    const results = await provider.searchShows(showTitle)
    // Prefer an exact title match; fall back to the first result.
    const match =
      results.find(
        r => r.show.title?.toLowerCase() === showTitle.toLowerCase(),
      ) ?? results[0]
    if (!match) return false

    let changed = false
    if (
      (show.externalLinks?.length ?? 0) === 0 &&
      match.show.externalLinks?.length
    ) {
      show.externalLinks = match.show.externalLinks
      changed = true
    }
    if (
      (show.streamingLinks?.length ?? 0) === 0 &&
      match.show.streamingLinks?.length
    ) {
      show.streamingLinks = match.show.streamingLinks
      changed = true
    }
    if (!show.summary?.trim() && match.show.summary?.trim()) {
      show.summary = match.show.summary
      changed = true
    }
    if (!show.timezone && match.show.timezone) {
      show.timezone = match.show.timezone
      changed = true
    }

    if (changed) {
      show.updatedAt = new Date()
      console.log(
        `[AniListLinks] Enriched "${show.title}": ` +
          `${show.externalLinks?.length ?? 0} external, ` +
          `${show.streamingLinks?.length ?? 0} streaming link(s)`,
      )
    }
    return changed
  } catch (err) {
    console.warn(
      `[AniListLinks] Enrichment failed for "${showTitle}": ` +
        (err instanceof Error ? err.message : String(err)),
    )
    return false
  }
}
