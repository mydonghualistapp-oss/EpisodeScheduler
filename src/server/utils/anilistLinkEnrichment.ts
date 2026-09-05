/** Cross-provider AniList link enrichment.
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
import {
  ENRICHMENT_TYPE,
  type EnrichmentStorage,
  runOrWait,
} from '../services/enrichment/EnrichmentGuard.ts'

async function _doAniListEnrichment(
  trackedShow: TrackedShow,
): Promise<boolean> {
  const show = trackedShow.show
  const hasLinks =
    (show.externalLinks?.length ?? 0) > 0 ||
    (show.streamingLinks?.length ?? 0) > 0
  if (hasLinks) return false
  const showTitle = show.title?.trim()
  if (!showTitle) return false

  // Only enrich anime/donghua — Western TV shows get irrelevant links from AniList.
  const source = (show.source ?? '').toLowerCase()
  const type = (show.type ?? '').toLowerCase()
  const lang = (show.language ?? '').toLowerCase()
  const isAnime =
    source === 'simkl' ||
    source === 'animeschedule' ||
    type.includes('anime') ||
    lang === 'ja' ||
    lang === 'zh'
  if (!isAnime) return false

  const provider = providerRegistry.getProvider('AniList')
  if (!provider) return false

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
}

export async function enrichShowLinksFromAniList(
  trackedShow: TrackedShow,
  storage?: EnrichmentStorage,
): Promise<boolean> {
  return runOrWait(trackedShow, () => _doAniListEnrichment(trackedShow), {
    type: ENRICHMENT_TYPE.ANILIST_LINKS,
    storage,
  })
}
