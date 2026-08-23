/**
 * Repository for Episode data persistence.
 *
 * Optimized for an automated episode scheduler with O(1) lookups
 * via indexes. Designed to support thousands of tracked shows and
 * hundreds of thousands of episodes without scanning.
 *
 * ─── Storage keys ────────────────────────────────────────────
 *
 * PRIMARY STORAGE
 *   episodes:{showId}
 *     Hash: externalId → Episode JSON
 *     All episodes for a show, keyed by the provider's external ID.
 *     Why: provider-aware dedup — "tvmaze-ep-12345" is globally unique
 *     but "12345" may collide across providers, so we key by showId+externalId.
 *
 * INDEXES
 *   episodes:index:id:{episodeId}
 *     String value: "{showId}|{externalId}"
 *     O(1) reverse lookup from internal episode ID to its storage location.
 *     Why: getById() needs to find the showId+externalId to read from the
 *     episodes:{showId} hash. Without this index, we'd have to scan every
 *     show's hash (O(n) across all tracked shows). A single-string value
 *     is cheaper than a hash since we only need one piece of data.
 *
 *   episodes:index:ext:{provider}:{externalId}
 *     String value: episodeId
 *     O(1) lookup by provider name + provider's external ID.
 *     Why: EpisodeWorker needs to check exists(provider, externalId)
 *     before creating duplicate ScheduledPosts. TVMaze episodes use bare
 *     numeric externalIds (e.g. "12345"), AnimeSchedule uses route slugs
 *     (e.g. "swallowed-star"). The provider
 *     prefix prevents collisions.
 *
 *   episodes:airdate:{YYYY-MM-DD}
 *     Hash: episodeId → "1"
 *     O(1) lookup of all episodes airing on a given date.
 *     Why: the scheduler needs "what's airing today?" and date-range
 *     queries for upcoming episode discovery. A hash per date is more
 *     efficient than scanning every episode hash.
 *
 * ─── Synchronization flow ────────────────────────────────────
 *
 * 1. SyncWorker fetches episodes from a provider (TVMaze, AnimeSchedule, etc.)
 * 2. Calls upsertMany() — existing episodes keep their ID and createdAt;
 *    new episodes get fresh IDs. Indexes are maintained automatically.
 * 3. EpisodeWorker calls exists() to check if a ScheduledPost already
 *    exists for an episode before creating a duplicate.
 */
import type {Episode} from '../../shared/models/Episode.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

/** Extract the provider prefix from an internal show ID (e.g. "tvmaze-355" → "tvmaze").
 *  Uses indexOf (first hyphen) — NOT lastIndexOf — because AnimeSchedule
 *  show IDs are route-based and contain internal hyphens
 *  (e.g. "animeschedule-koupen-chan" → "animeschedule", not "animeschedule-koupen").
 */
function extractProviderFromShowId(showId: string): string {
  const idx = showId.indexOf('-')
  return idx > 0 ? showId.slice(0, idx) : showId
}

export class EpisodeRepository {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  // ─── Primary storage ──────────────────────────────────────

  /**
   * Save a single episode (insert or overwrite). Maintains all indexes.
   * O(1) — one hset + up to 3 index writes.
   */
  async save(episode: Episode): Promise<void> {
    const showId = episode.showId
    const externalId = episode.externalId

    // Primary storage: episodes:{showId} hash, field = externalId
    await this.storage.hset(
      `episodes:${showId}`,
      externalId,
      JSON.stringify(episode),
    )

    // Index 1: id → {showId}|{externalId}
    await this.storage.set(
      `episodes:index:id:${episode.id}`,
      `${showId}|${externalId}`,
    )

    // Index 2: provider:externalId → episodeId
    const provider = extractProviderFromShowId(showId)
    await this.storage.set(
      `episodes:index:ext:${provider}:${externalId}`,
      episode.id,
    )

    // Index 3: airdate:{YYYY-MM-DD} hash, field = episodeId → "1"
    if (episode.airDate) {
      await this.storage.hset(
        `episodes:airdate:${episode.airDate}`,
        episode.id,
        '1',
      )
    }
  }

  /**
   * Save a batch of episodes. O(n).
   */
  async saveMany(episodes: Episode[]): Promise<void> {
    for (const episode of episodes) {
      await this.save(episode)
    }
  }

  /**
   * Upsert a single episode: if an episode with the same provider+externalId
   * already exists, preserve its `id` and `createdAt`, updating only metadata.
   * If it doesn't exist, insert as new.
   * O(1).
   */
  async upsert(episode: Episode): Promise<Episode> {
    const provider = extractProviderFromShowId(episode.showId)
    const indexKey = `episodes:index:ext:${provider}:${episode.externalId}`
    const existingId = await this.storage.get(indexKey)

    if (existingId) {
      // Existing episode — preserve id and createdAt, update everything else
      const existing = await this.getById(existingId)
      if (existing) {
        // console.log( // verbose — uncomment for debugging
        //   `[EpisodeRepo] upsert EXISTING: provider=${provider} externalId=\"${episode.externalId}\" ` +
        //   `existingId=\"${existing.id}\" indexKey=\"${indexKey}\" S${episode.seasonNumber}E${episode.episodeNumber}`,
        // )
        const updated: Episode = {
          ...episode,
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: new Date(),
        }
        await this.save(updated)
        return updated
      }
      // existingId found in index but getById returned null — index is stale.
      // Recreate the episode fresh so the index gets cleaned up.
      console.warn(
        `[EpisodeRepo] upsert ORPHAN INDEX: external index ${indexKey} points to ${existingId} ` +
          `but getById returned null — overwriting with new episode`,
      )
    }

    // New episode
    // console.log( // verbose — uncomment for debugging
    //   `[EpisodeRepo] upsert NEW: provider=${provider} externalId="${episode.externalId}" ` +
    //   `episodeId="${episode.id}" S${episode.seasonNumber}E${episode.episodeNumber} ` +
    //   `indexKey="${indexKey}"`,
    // )
    episode.createdAt = new Date()
    episode.updatedAt = new Date()
    await this.save(episode)
    return episode
  }

  /**
   * Upsert a batch of episodes. O(n).
   */
  async upsertMany(episodes: Episode[]): Promise<Episode[]> {
    const results: Episode[] = []
    for (const episode of episodes) {
      const result = await this.upsert(episode)
      results.push(result)
    }
    return results
  }

  // ─── Lookups ──────────────────────────────────────────────

  /**
   * Get an episode by its internal ID (e.g. "tvmaze-ep-12345").
   * O(1) — reads the id index, then the primary hash.
   */
  async getById(id: string): Promise<Episode | null> {
    const location = await this.storage.get(`episodes:index:id:${id}`)
    if (!location) return null

    const [showId, externalId] = location.split('|')
    if (!showId || !externalId) return null

    const raw = await this.storage.hget(`episodes:${showId}`, externalId)
    if (!raw) return null
    return JSON.parse(raw) as Episode
  }

  /**
   * Get an episode by provider name and the provider's external ID.
   * O(1) — reads the external index, then getById.
   *
   * @param provider - Provider name (e.g. "tvmaze", "animeschedule")
   * @param externalId - The provider's episode ID (e.g. "12345", "swallowed-star-193")
   */
  async getByExternalId(
    provider: string,
    externalId: string,
  ): Promise<Episode | null> {
    const episodeId = await this.storage.get(
      `episodes:index:ext:${provider}:${externalId}`,
    )
    if (!episodeId) return null
    return this.getById(episodeId)
  }

  /**
   * Check whether an episode exists by provider + external ID.
   * O(1) — reads the external index only.
   */
  async exists(provider: string, externalId: string): Promise<boolean> {
    const episodeId = await this.storage.get(
      `episodes:index:ext:${provider}:${externalId}`,
    )
    return episodeId !== null
  }

  /**
   * Get all episodes for a show, ordered by season/episode number.
   * O(hash_size) — reads the show's full episode hash.
   */
  async getByShowId(showId: string): Promise<Episode[]> {
    const raw = await this.storage.hgetall(`episodes:${showId}`)
    const episodes = Object.values(raw).map(r => JSON.parse(r) as Episode)
    episodes.sort((a, b) => {
      if (a.seasonNumber !== b.seasonNumber)
        return a.seasonNumber - b.seasonNumber
      return a.episodeNumber - b.episodeNumber
    })
    return episodes
  }

  /**
   * Get upcoming (not yet aired) episodes for a show, ordered by air date.
   * 
   * An episode is considered "upcoming" when:
   *   1. isAired is false, AND
   *   2. its enriched airDateTimeUtc (if available) hasn't passed yet,
   *      OR its raw airDate hasn't passed yet.
   *
   * Without check 2, episodes whose SIMKL isAired is still false but whose
   * AnimeSchedule-enriched air time has already passed would pollute the
   * "next episode" slot, making the countdown stuck at 00:00:00.
   */
  async getUpcomingByShowId(showId: string): Promise<Episode[]> {
    const all = await this.getByShowId(showId)
    const now = Date.now()
    return all.filter(e => {
      // Already marked as aired by the provider — never upcoming.
      if (e.isAired) return false
      // Enriched UTC instant available — use it as the authoritative check.
      if (e.airDateTimeUtc) {
        return new Date(e.airDateTimeUtc).getTime() > now
      }
      // No enriched time — fall back to the raw airDate.
      if (e.airDate) {
        return new Date(e.airDate).getTime() > now
      }
      // No date info at all — include it (best-effort).
      return true
    })
  }

  /**
   * Get the next unaired episode for a show (earliest by air date).
   * Returns null if no upcoming episodes exist.
   */
  async getNextEpisode(showId: string): Promise<Episode | null> {
    const upcoming = await this.getUpcomingByShowId(showId)
    if (upcoming.length === 0) return null
    upcoming.sort(
      (a, b) => new Date(a.airDate).getTime() - new Date(b.airDate).getTime(),
    )
    return upcoming[0] ?? null
  }

  /**
   * Get all episodes airing on a specific date.
   * O(index_size) — reads the airdate index, then getById for each.
   */
  async getByAirDate(date: string): Promise<Episode[]> {
    const ids = await this.storage.hkeys(`episodes:airdate:${date}`)
    if (ids.length === 0) return []

    const episodes: Episode[] = []
    for (const id of ids) {
      const ep = await this.getById(id)
      if (ep) episodes.push(ep)
    }
    return episodes
  }

  /**
   * Get episodes that air between two dates (inclusive).
   * Iterates day-by-day through the range, reading the airdate index for each day.
   * Limited to ~31 days max to avoid performance issues.
   */
  async getByAirDateRange(
    fromDate: string,
    toDate: string,
  ): Promise<Episode[]> {
    const episodes: Episode[] = []
    const from = new Date(fromDate)
    const to = new Date(toDate)
    const msPerDay = 86_400_000

    for (let d = from.getTime(); d <= to.getTime(); d += msPerDay) {
      const dateStr = new Date(d).toISOString().slice(0, 10)
      const ids = await this.storage.hkeys(`episodes:airdate:${dateStr}`)
      for (const id of ids) {
        const ep = await this.getById(id)
        if (ep) episodes.push(ep)
      }
    }
    return episodes
  }

  /**
   * Update specific fields on an existing episode.
   * O(1) — getById then save (which re-writes indexes).
   */
  async updateEpisode(
    id: string,
    patch: Partial<Episode>,
  ): Promise<Episode | null> {
    const existing = await this.getById(id)
    if (!existing) return null

    const updated: Episode = {
      ...existing,
      ...patch,
      id: existing.id, // never change the ID
      createdAt: existing.createdAt, // never change creation time
      updatedAt: new Date(),
    }
    await this.save(updated)
    return updated
  }

  // ─── Deletion ─────────────────────────────────────────────

  /**
   * Delete all episodes for a show AND clean every associated index.
   * O(hash_size) — iterates each episode in the show to remove indexes.
   */
  async deleteByShowId(showId: string): Promise<void> {
    const all = await this.storage.hgetall(`episodes:${showId}`)
    const episodes = Object.values(all).map(r => JSON.parse(r) as Episode)
    const provider = extractProviderFromShowId(showId)

    // Clean all indexes for each episode
    for (const ep of episodes) {
      // Index 1: id index
      await this.storage.del(`episodes:index:id:${ep.id}`)

      // Index 2: external index
      await this.storage.del(`episodes:index:ext:${provider}:${ep.externalId}`)

      // Index 3: airdate index
      if (ep.airDate) {
        await this.storage.hdel(`episodes:airdate:${ep.airDate}`, [ep.id])
      }
    }

    // Delete the primary hash
    await this.storage.del(`episodes:${showId}`)
  }
}
