/**
 * Search service — the only service that knows about providers.
 * The rest of the app calls this to search for shows.
 *
 * Two-stage ranking:
 *   1. Providers return their results with their own confidence scores.
 *   2. A second-stage text relevance filter re-ranks by how closely
 *      the title matches the user's query — exact matches first,
 *      then prefix, whole-word, partial — discarding noise.
 *
 * Routing:
 *   - TVMaze for Western TV
 *   - AnimeSchedule for anime/donghua
 *   - Results from both paths are merged and deduped by normalized title.
 */
import type {ProviderRegistry} from '../providers/ProviderRegistry.ts'
import type {ProviderSearchResult} from '../providers/types.ts'

const MIN_RELEVANCE = 0.25

/** Strip punctuation and normalize to lowercase for comparison.
 *  Uses Unicode-aware regex so Cyrillic, CJK, and other non-Latin
 *  scripts are preserved — JavaScript's \w only matches [a-zA-Z0-9_]. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '') // preserve letters, numbers, whitespace across all scripts
    .replace(/\s+/g, ' ')
    .trim()
}

/** Split into individual normalized words (stop words with length ≤ 1 are kept
 *  — "The Rookie" should match "Rookie" but "The" alone won't because it's
 *  too short to be a useful standalone query). */
function words(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter(w => w.length > 0)
}

/**
 * Score how well a show title matches the user's query.
 * Returns 0-1 where 1 = exact match, 0 = no relevance.
 *
 * Tiers:
 *   1.0 – Exact normalized match
 *   0.9 – Title starts with the query
 *   0.8 – All query words appear in title as whole words
 *   0.6 – All query words appear somewhere in title (substring)
 *   0.4 – At least half the query words appear
 *   0.2 – Any single query word appears
 *   0.0 – No match
 */
function scoreTitleRelevance(query: string, title: string): number {
  const q = normalize(query)
  const t = normalize(title)

  if (!q || !t) return 0

  // Tier 1: exact match
  if (t === q) return 1.0

  // Tier 2: title starts with query (prefix)
  if (t.startsWith(q)) return 0.9

  const qWords = words(query)
  const tWords = words(title)

  // Tier 3: all query words as whole words in title
  if (qWords.length > 0 && qWords.every(qw => tWords.includes(qw))) {
    return 0.8
  }

  // Tier 4: all query words appear as substrings
  if (qWords.length > 0 && qWords.every(qw => t.includes(qw))) {
    return 0.6
  }

  // Tier 5: at least half the query words appear
  const matchCount = qWords.filter(qw => t.includes(qw)).length
  const ratio = matchCount / qWords.length
  if (ratio >= 0.5) return 0.4

  // Tier 6: any single word matches
  if (matchCount > 0) return 0.2

  return 0
}

export class SearchService {
  private readonly registry: ProviderRegistry

  constructor(registry: ProviderRegistry) {
    this.registry = registry
  }

  /**
   * Search for shows by query string.
   *
   * Routing:
   *   TVMaze       → primary for Western TV shows
   *   SIMKL        → primary for anime/donghua; fallback for TV
   *   AnimeSchedule → fallback for anime/donghua not on SIMKL
   *
   * All run in parallel. Results merged, re-ranked by text relevance.
   */
  async searchShows(query: string): Promise<{
    shows: ProviderSearchResult['show'][]
    providerStatus: {total: number; succeeded: number; failed: number}
  }> {
    const tvmaze = this.registry.getProvider('TVMaze')
    const anilist = this.registry.getProvider('AniList')

    const [tvmazeResult, animeResult, anilistResult] = await Promise.all([
      tvmaze
        ? tvmaze
            .searchShows(query)
            .then(
              (
                results,
              ): {
                results: ProviderSearchResult[]
                succeeded: number
                failed: number
              } => {
                console.log(
                  `[SearchService] TVMaze returned ${results.length} results for "${query}"`,
                )
                return {results, succeeded: 1, failed: 0}
              },
            )
            .catch(err => {
              console.error(
                `[SearchService] TVMaze search failed for "${query}":`,
                err instanceof Error ? err.message : err,
              )
              return {
                results: [] as ProviderSearchResult[],
                succeeded: 0,
                failed: 1,
              }
            })
        : Promise.resolve({
            results: [] as ProviderSearchResult[],
            succeeded: 0,
            failed: 0,
          }),
      this.registry.searchWithFallback('SIMKL', 'AnimeSchedule', query),
      anilist
        ? anilist
            .searchShows(query)
            .then(
              (
                results,
              ): {
                results: ProviderSearchResult[]
                succeeded: number
                failed: number
              } => {
                console.log(
                  `[SearchService] AniList returned ${results.length} results for "${query}"`,
                )
                return {results, succeeded: 1, failed: 0}
              },
            )
            .catch(err => {
              console.error(
                `[SearchService] AniList search failed for "${query}":`,
                err instanceof Error ? err.message : err,
              )
              return {
                results: [] as ProviderSearchResult[],
                succeeded: 0,
                failed: 1,
              }
            })
        : Promise.resolve({
            results: [] as ProviderSearchResult[],
            succeeded: 0,
            failed: 0,
          }),
    ])

    console.log(
      `[SearchService] TVMaze: ${tvmazeResult.results.length}, Anime path: ${animeResult.results.length}, AniList: ${anilistResult.results.length}`,
    )

    // Score every result by text relevance to the query, not just provider confidence.
    const scored = [
      ...tvmazeResult.results,
      ...animeResult.results,
      ...anilistResult.results,
    ].map(r => ({
      result: r,
      textScore: scoreTitleRelevance(query, r.show.title),
    }))

    // Log scoring for debug
    if (scored.length > 0) {
      const sample = scored
        .slice(0, 5)
        .map(s => `"${s.result.show.title}"=${s.textScore}`)
        .join(', ')
      console.log(`[SearchService] Text scores: ${sample}`)
    }

    // Drop results below the minimum relevance threshold
    const relevant = scored.filter(s => s.textScore >= MIN_RELEVANCE)
    if (relevant.length < scored.length) {
      console.log(
        `[SearchService] Relevance filter: ${scored.length} → ${relevant.length} (threshold ${MIN_RELEVANCE})`,
      )
    }

    // Rank: primary = text relevance (desc), secondary = provider confidence (desc)
    relevant.sort((a, b) => {
      if (a.textScore !== b.textScore) return b.textScore - a.textScore
      return b.result.confidence - a.result.confidence
    })

    // Drop ended/cancelled shows FIRST — before title dedup — so that when
    // two different shows share a title (e.g. Dark Matter 2015 vs 2024),
    // the ended one is removed and the active one survives dedup.
    // Matches provider-specific status wording: TVMaze ("Ended", "Canceled",
    // "Finished"), SIMKL ("ended", "canceled", "completed"), etc.
    const active = relevant.filter(s => {
      const st = s.result.show.status?.toLowerCase().trim()
      if (!st) return true // unknown status → keep
      return !/ended|finish|cancel|completed/.test(st)
    })
    if (active.length < relevant.length) {
      console.log(
        `[SearchService] Status filter: ${relevant.length} → ${active.length} (removed ended/cancelled)`,
      )
    }

    // Deduplicate by normalized title (keep highest-scoring)
    const seenTitles = new Set<string>()
    const merged: ProviderSearchResult[] = []
    for (const s of active) {
      const normalized = normalize(s.result.show.title)
      if (!seenTitles.has(normalized)) {
        seenTitles.add(normalized)
        // Override the provider confidence with the text relevance score
        // so the UI shows an honest relevance indicator
        merged.push({
          ...s.result,
          confidence: s.textScore,
        })
      }
    }

    // Cap at 20 results
    if (merged.length > 20) {
      console.log(`[SearchService] Capping results: ${merged.length} → 20`)
      merged.length = 20
    }

    return {
      shows: merged.map(r => r.show),
      providerStatus: {
        total:
          (tvmaze ? 1 : 0) +
          animeResult.providerStatus.total +
          (anilist ? 1 : 0),
        succeeded:
          tvmazeResult.succeeded +
          animeResult.providerStatus.succeeded +
          anilistResult.succeeded,
        failed:
          tvmazeResult.failed +
          animeResult.providerStatus.failed +
          anilistResult.failed,
      },
    }
  }
}
