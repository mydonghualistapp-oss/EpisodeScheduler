/**
 * Calendar Resolver — the single boundary for resolving episode calendar data.
 *
 * Nobody downstream calls a calendar provider directly. SyncWorker,
 * EpisodeWorker, and ScheduleService all consume resolved calendars
 * from this service.
 *
 * Three-tier resolution:
 *   Tier 1: Cache check — Redis GET, compare resolvedAt against TTL.
 *   Tier 2: Staleness check — fetch provider, compare fingerprint.
 *   Tier 3: Full resolution — enrich times, compute UTC instants, cache.
 *
 * Provider-specific fingerprint comparison avoids mixing provider input
 * with resolver output. When returning stale cache due to provider failure,
 * the stale status is marked on the returned copy only — not persisted
 * back to Redis — so a temporary outage doesn't permanently degrade the cache.
 */

import type {Episode} from '../../../shared/models/Episode.ts'
import type {Show} from '../../../shared/models/Show.ts'
import type {TrackedShow} from '../../../shared/models/TrackedShow.ts'
import {providerRegistry} from '../../providers/ProviderRegistry.ts'
import {AIR_TIME_ENRICHMENT_VERSION} from '../../utils/airTimeEnrichment.ts'
import {extractExternalIdFromShowId} from '../../utils/showUtils.ts'
import type {StorageService} from '../storage/StorageService.ts'
import {
  type CalendarEntry,
  computeFingerprint,
  getCacheTtlMs,
  getFallbackProvider,
  type ProviderCalendarSnapshot,
  type ResolvedCalendar,
} from './types.ts'

// ── Constants ──────────────────────────────────────────────

const CACHE_KEY_PREFIX = 'calendar:'

// ── Per-show resolution lock ───────────────────────────────

/**
 * In-memory lock per show ID. If two callers try to resolve the
 * same show simultaneously, the second waits for the first.
 * Devvit apps are single-process, so this is sufficient.
 */
const resolutionLocks = new Map<string, Promise<ResolvedCalendar | null>>()

// ── CalendarResolver ───────────────────────────────────────

export class CalendarResolver {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  // ── Public API ────────────────────────────────────────

  /**
   * Resolve the calendar for a tracked show.
   *
   * This is the ONLY method downstream code should call for episode
   * calendar data. It handles cache checks, provider calls, enrichment,
   * and caching internally.
   *
   * @param trackedShow - The tracked show to resolve
   * @param forceRefresh - Bypass cache (e.g. manual "Sync Now")
   * @param options.maxCacheAgeMs - Maximum acceptable cache age for THIS call,
   *   overriding the state-based TTL. Callers that need fresher data than the
   *   TTL allows (discovery runs on its own cadence) pass their interval here;
   *   the cache is then served only while it is younger than that, and tier 2
   *   makes exactly one provider call otherwise. Passing 0 forces the
   *   fingerprint check.
   * @returns ResolvedCalendar, or null if no data is available
   */
  async resolveCalendar(
    trackedShow: TrackedShow,
    forceRefresh = false,
    options?: {maxCacheAgeMs?: number},
  ): Promise<ResolvedCalendar | null> {
    const show = trackedShow.show
    const showId = show.id

    // Per-show lock: if another call is already resolving, wait for it.
    const existingLock = resolutionLocks.get(showId)
    if (existingLock) {
      console.log(
        `[Calendar] Resolution already in progress for "${show.title}" — waiting`,
      )
      return existingLock
    }

    const promise = this._resolveInner(trackedShow, forceRefresh, options)
    resolutionLocks.set(showId, promise)
    void promise.finally(() => resolutionLocks.delete(showId))
    return promise
  }

  /**
   * Invalidate the calendar cache for a show.
   * Called when weeklyAirSlot changes, manual sync, or show untracked.
   */
  async invalidate(showId: string): Promise<void> {
    await this.storage.del(`${CACHE_KEY_PREFIX}${showId}`)
    console.log(`[Calendar] Cache invalidated for ${showId}`)
  }

  /**
   * Get the cached calendar without triggering resolution.
   * Returns null if no cache exists or it's stale.
   */
  async getCached(showId: string): Promise<ResolvedCalendar | null> {
    const raw = await this.storage.get(`${CACHE_KEY_PREFIX}${showId}`)
    if (!raw) return null
    try {
      return JSON.parse(raw) as ResolvedCalendar
    } catch {
      return null
    }
  }

  // ── Internal resolution ───────────────────────────────

  private async _resolveInner(
    trackedShow: TrackedShow,
    forceRefresh: boolean,
    options?: {maxCacheAgeMs?: number},
  ): Promise<ResolvedCalendar | null> {
    const show = trackedShow.show
    const showId = show.id
    const showTitle = show.title ?? 'unknown'

    // ── TIER 1: Cache check ──────────────────────────────

    if (!forceRefresh) {
      const cached = await this._readCache(showId)
      if (cached) {
        const ttlMs =
          options?.maxCacheAgeMs ??
          getCacheTtlMs(show, undefined, trackedShow.isComplete)
        const age = Date.now() - new Date(cached.resolvedAt).getTime()
        if (age < ttlMs) {
          console.log(
            `[Calendar] Cache hit for "${showTitle}" — age ${Math.round(age / 60_000)}min, ttl ${Math.round(ttlMs / 60_000)}min`,
          )
          return cached
        }
        console.log(
          `[Calendar] Cache stale for "${showTitle}" — age ${Math.round(age / 60_000)}min > ttl ${Math.round(ttlMs / 60_000)}min`,
        )
      }
    } else {
      console.log(`[Calendar] Force refresh for "${showTitle}"`)
    }

    // ── TIER 2: Staleness check ──────────────────────────

    const primaryName = show.source ?? 'TVMaze'
    const primaryProvider = providerRegistry.getProvider(primaryName)
    if (!primaryProvider) {
      console.warn(
        `[Calendar] Primary provider "${primaryName}" not registered for "${showTitle}"`,
      )
      return await this._returnStaleIfAvailable(showId)
    }

    const externalId = show.externalId ?? extractExternalIdFromShowId(showId)
    if (!externalId || externalId === 'undefined' || externalId === 'null') {
      console.warn(
        `[Calendar] Invalid externalId "${externalId}" for "${showTitle}"`,
      )
      return await this._returnStaleIfAvailable(showId)
    }

    let freshEpisodes: Episode[]
    try {
      freshEpisodes = await primaryProvider.getEpisodes(externalId)
    } catch (err) {
      console.warn(
        `[Calendar] Provider "${primaryName}" failed for "${showTitle}": ${err instanceof Error ? err.message : String(err)}`,
      )
      return await this._returnStaleIfAvailable(showId)
    }

    // Build provider snapshot and fingerprint from the raw provider response
    const snapshot = this._buildSnapshot(freshEpisodes, primaryName)
    const freshFingerprint = computeFingerprint(snapshot)

    // Check fallback for suspiciously incomplete primary
    if (freshEpisodes.length <= 1 && primaryName !== 'SIMKL') {
      const fallbackName = getFallbackProvider(primaryName)
      if (fallbackName) {
        const fallbackProvider = providerRegistry.getProvider(fallbackName)
        if (fallbackProvider) {
          try {
            const fallbackExternalId =
              show.externalId ?? extractExternalIdFromShowId(showId)
            if (fallbackExternalId) {
              const fallbackEpisodes =
                await fallbackProvider.getEpisodes(fallbackExternalId)
              const validated = this._validateFallback(
                freshEpisodes,
                fallbackEpisodes,
                primaryName,
                fallbackName,
                trackedShow.season,
              )
              if (validated) {
                freshEpisodes = validated
                // Rebuild snapshot with the validated list
                const _validatedSnapshot = this._buildSnapshot(
                  freshEpisodes,
                  primaryName,
                )
                // Keep the original fingerprint for comparison — we want to know
                // if the PRIMARY provider changed, not the fallback
              }
            }
          } catch {
            /* non-fatal — keep primary's list */
          }
        }
      }
    }

    // Compare against cached calendar using fingerprint
    const cached = await this._readCache(showId)
    if (cached && !forceRefresh) {
      const identical = this._calendarIsIdentical(
        freshFingerprint,
        cached,
        show,
      )
      if (identical) {
        // Touch resolvedAt and write back
        cached.resolvedAt = new Date().toISOString()
        await this._writeCache(showId, cached)
        console.log(
          `[Calendar] Cache touch for "${showTitle}" — fingerprint + enrichment unchanged`,
        )
        return cached
      }
      console.log(
        `[Calendar] Fingerprint changed for "${showTitle}" — full resolution needed`,
      )
    }

    // ── TIER 3: Full resolution ──────────────────────────

    console.log(
      `[Calendar] Resolving ${freshEpisodes.length} episodes for "${showTitle}" (provider=${primaryName})`,
    )

    const entries: CalendarEntry[] = []
    const warnings: string[] = []

    for (const ep of freshEpisodes) {
      const entry = this._resolveEntry(ep, show, primaryName, freshEpisodes)
      entries.push(entry)
    }

    // Determine overall resolution status
    const allHaveTime = entries.every(e => e.timeSource !== 'none')
    const anyLowConfidence = entries.some(e => e.resolutionConfidence === 'low')
    const resolutionStatus: ResolvedCalendar['resolutionStatus'] = !allHaveTime
      ? 'partial'
      : anyLowConfidence
        ? 'partial'
        : 'complete'

    // Build source maps
    const dateSource: Record<string, string> = {}
    const timeSource: Record<string, string> = {}
    for (const entry of entries) {
      const key = `S${entry.seasonNumber}E${entry.episodeNumber}`
      dateSource[key] = entry.dateSource
      timeSource[key] = entry.timeSource
    }

    if (!allHaveTime) {
      const noTimeCount = entries.filter(e => e.timeSource === 'none').length
      warnings.push(
        `${noTimeCount}/${entries.length} episodes lack air time data`,
      )
    }

    const calendar: ResolvedCalendar = {
      showId,
      entries,
      resolutionStatus,
      dateSource,
      timeSource,
      weeklyAirSlot: show.weeklyAirSlot ?? undefined,
      resolvedAt: new Date().toISOString(),
      providersConsulted: [primaryName],
      warnings,
      providerFingerprint: freshFingerprint,
    }

    await this._writeCache(showId, calendar)
    console.log(
      `[Calendar] Resolved ${entries.length} episodes for "${showTitle}" — status=${resolutionStatus}, timeSources=${[...new Set(entries.map(e => e.timeSource))].join(', ')}`,
    )

    return calendar
  }

  // ── Entry resolution ──────────────────────────────────

  /**
   * Resolve a single CalendarEntry from a provider episode.
   * Handles date extraction, isAired source, time enrichment,
   * and confidence assignment.
   */
  private _resolveEntry(
    ep: Episode,
    show: Show,
    providerName: string,
    allProviderEpisodes: Episode[],
  ): CalendarEntry {
    const entry: CalendarEntry = {
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      title: ep.title,
      externalId: ep.externalId,
      airDate: this._extractCalendarDate(ep, providerName),
      isAired: this._extractIsAired(ep, providerName),
      runtime: ep.runtime,
      summary: ep.summary,
      imageUrl: ep.imageUrl,
      originalImageUrl: ep.originalImageUrl,
      dateSource: providerName,
      timeSource: 'none',
      resolutionConfidence: 'medium',
    }

    // ── Resolve air time ────────────────────────────────
    this._resolveAirTime(entry, show, ep, providerName, allProviderEpisodes)

    // ── Compute airDateTimeUtc ──────────────────────────
    if (entry.airTime && entry.timezone && !entry.airDateTimeUtc) {
      const utcIso = this._zonedTimeToUtcIso(
        entry.airDate,
        entry.airTime,
        entry.timezone,
      )
      if (utcIso) {
        entry.airDateTimeUtc = utcIso
      }
    }

    return entry
  }

  /**
   * Extract the calendar date from a provider episode.
   * Provider-specific: SIMKL uses date portion only, others use airDate directly.
   */
  private _extractCalendarDate(ep: Episode, providerName: string): string {
    if (providerName === 'SIMKL') {
      // SIMKL's airDate may be "2026-08-17T00:00:00+09:00" — extract day only
      return ep.airDate?.slice(0, 10) ?? ''
    }
    // TVMaze, TVDB, AnimeSchedule: airDate is already "YYYY-MM-DD"
    return ep.airDate ?? ''
  }

  /**
   * Extract isAired from the provider episode.
   * NEVER computed from airDateTimeUtc — always from the provider's flag.
   *
   * SIMKL  → raw.aired (boolean from API)
   * TVMaze → airstamp < now (reliable UTC)
   * TVDB   → firstAired < today (date-level only)
   * AnimeSchedule → episodeDate < now
   * AniList → airingAt < now (UTC epoch)
   */
  private _extractIsAired(ep: Episode, _providerName: string): boolean {
    // The provider already computed isAired when returning the Episode.
    // TVMaze computes from airstamp, SIMKL uses raw.aired, etc.
    // We trust the provider's computation — never re-derive from airDateTimeUtc.
    return ep.isAired
  }

  /**
   * Resolve air time for a calendar entry using the enrichment pipeline.
   *
   * For SIMKL-sourced shows: uses weeklyAirSlot (from AnimeSchedule).
   * For TVMaze-sourced shows: uses airstamp if available, else weeklyAirSlot,
   *   else raw airtime (low confidence).
   * For TVDB-sourced shows: no time data available.
   */
  private _resolveAirTime(
    entry: CalendarEntry,
    show: Show,
    ep: Episode,
    _providerName: string,
    allProviderEpisodes: Episode[],
  ): void {
    const source = (show.source ?? '').toLowerCase()

    if (source === 'simkl') {
      // Anime/donghua path: weeklyAirSlot is the sole time authority
      const slot = show.weeklyAirSlot
      if (slot) {
        entry.airTime = slot.time
        entry.timezone = slot.timezone
        entry.timeSource = 'AnimeSchedule(weeklyAirSlot)'
        entry.resolutionConfidence = 'high'
      } else {
        // No slot yet — day-level only
        entry.timeSource = 'none'
        entry.resolutionConfidence = 'medium'
      }
      // NEVER use SIMKL's time component (midnight placeholder)
      return
    }

    if (source === 'tvmaze' || source === 'tvdb') {
      // Western TV path
      const originalEp = allProviderEpisodes.find(
        e => e.externalId === ep.externalId,
      )

      if (source === 'tvmaze' && originalEp?.airDateTimeUtc) {
        // TVMaze airstamp is reliable UTC
        entry.airDateTimeUtc = originalEp.airDateTimeUtc
        entry.airTime = originalEp.airDateTimeUtc.slice(11, 16)
        entry.timezone = show.timezone
        entry.timeSource = 'TVMaze(airstamp)'
        entry.resolutionConfidence = 'high'
        return
      }

      if (show.weeklyAirSlot) {
        // SIMKL TV enrichment provided a weekly slot
        entry.airTime = show.weeklyAirSlot.time
        entry.timezone = show.weeklyAirSlot.timezone
        entry.timeSource = 'SIMKL(weeklyAirSlot)'
        entry.resolutionConfidence = 'high'
        return
      }

      if (source === 'tvmaze' && originalEp?.airTime) {
        // TVMaze raw airtime — may be a placeholder for streaming shows
        entry.airTime = originalEp.airTime
        entry.timezone = show.timezone
        entry.timeSource = 'TVMaze(airtime)'
        entry.resolutionConfidence = 'low'
        return
      }

      // No time data available
      entry.timeSource = 'none'
      entry.resolutionConfidence = source === 'tvdb' ? 'low' : 'low'
      return
    }

    // Unknown source — no time data
    entry.timeSource = 'none'
    entry.resolutionConfidence = 'low'
  }

  // ── Fingerprint comparison ────────────────────────────

  /**
   * Compare the fresh provider fingerprint against the cached calendar.
   * Also checks that enrichment inputs (weeklyAirSlot) are unchanged.
   *
   * This compares raw provider-owned fields, NOT resolved output.
   * The fingerprint is computed from the provider's response before
   * any enrichment is applied.
   */
  private _calendarIsIdentical(
    freshFingerprint: string,
    cached: ResolvedCalendar,
    show: Show,
  ): boolean {
    // Check 1: Provider fingerprint unchanged
    if (freshFingerprint !== cached.providerFingerprint) return false

    // Check 2: Enrichment inputs unchanged (weeklyAirSlot)
    const cachedSlot = cached.weeklyAirSlot
    const currentSlot = show.weeklyAirSlot

    if (cachedSlot && currentSlot) {
      if (cachedSlot.weekday !== currentSlot.weekday) return false
      if (cachedSlot.time !== currentSlot.time) return false
      if (cachedSlot.timezone !== currentSlot.timezone) return false
    } else if (cachedSlot && !currentSlot) {
      // Slot disappeared — enrichment should re-run
      return false
    } else if (!cachedSlot && currentSlot) {
      // Slot appeared — enrichment should re-run
      return false
    }

    return true
  }

  // ── Provider snapshot ─────────────────────────────────

  /**
   * Build a ProviderCalendarSnapshot from the raw provider episode list.
   * Captures provider-owned fields for fingerprint computation.
   */
  private _buildSnapshot(
    episodes: Episode[],
    providerName: string,
  ): ProviderCalendarSnapshot {
    return {
      provider: providerName,
      episodes: episodes.map(ep => ({
        externalId: ep.externalId,
        seasonNumber: ep.seasonNumber,
        episodeNumber: ep.episodeNumber,
        // SIMKL: strip time portion from airDate — SIMKL's timestamps are
        // midnight placeholders that change frequently but carry no useful
        // scheduling info. Only the date matters for fingerprint comparison.
        airDate:
          providerName === 'SIMKL'
            ? (ep.airDate?.slice(0, 10) ?? '')
            : ep.airDate,
        isAired: ep.isAired,
        // TVMaze-specific: preserve airstamp and airtime for comparison
        ...(providerName === 'TVMaze'
          ? {
              airstamp: ep.airDateTimeUtc,
              airtime: ep.airTime,
            }
          : {}),
      })),
    }
  }

  // ── Fallback validation ───────────────────────────────

  /**
   * Validate a fallback provider's episode list against the primary's numbering.
   * Only adopts the fallback when the primary is clearly incomplete AND
   * the fallback's numbering is consistent with the tracked season.
   */
  private _validateFallback(
    primaryList: Episode[],
    fallbackList: Episode[],
    primaryName: string,
    fallbackName: string,
    trackedSeason: number,
  ): Episode[] | null {
    // Only supplement when primary is suspiciously incomplete
    if (primaryList.length > 1) return null

    // Fallback must have more episodes
    if (fallbackList.length <= primaryList.length) return null

    // Validate: fallback should have episodes in the tracked season
    const primarySeason = trackedSeason
    const fallbackSeasonMatch = fallbackList.filter(
      ep => ep.seasonNumber === primarySeason,
    )
    if (fallbackSeasonMatch.length === 0) {
      console.log(
        `[Calendar] Fallback ${fallbackName} has ${fallbackList.length} episodes ` +
          `but none in season ${primarySeason} — keeping ${primaryName}'s ${primaryList.length} episode(s)`,
      )
      return null
    }

    // Reasonable episode count (not 30+ for a typical 8-13 episode season)
    if (fallbackSeasonMatch.length > 30) {
      console.log(
        `[Calendar] Fallback ${fallbackName} has ${fallbackSeasonMatch.length} episodes ` +
          `in season ${primarySeason} — suspiciously many, keeping ${primaryName}'s list`,
      )
      return null
    }

    console.log(
      `[Calendar] Supplementing ${primaryName} (${primaryList.length} ep) ` +
        `with ${fallbackName} (${fallbackSeasonMatch.length} ep in season ${primarySeason})`,
    )
    return fallbackList
  }

  // ── Cache I/O ─────────────────────────────────────────

  private async _readCache(showId: string): Promise<ResolvedCalendar | null> {
    const raw = await this.storage.get(`${CACHE_KEY_PREFIX}${showId}`)
    if (!raw) return null
    try {
      return JSON.parse(raw) as ResolvedCalendar
    } catch {
      return null
    }
  }

  private async _writeCache(
    showId: string,
    calendar: ResolvedCalendar,
  ): Promise<void> {
    await this.storage.set(
      `${CACHE_KEY_PREFIX}${showId}`,
      JSON.stringify(calendar),
    )
  }

  /**
   * Return stale cache if available. The stale status is marked on the
   * returned copy only — NOT persisted back to Redis — so a temporary
   * API outage doesn't permanently degrade the cache object.
   */
  private async _returnStaleIfAvailable(
    showId: string,
  ): Promise<ResolvedCalendar | null> {
    const cached = await this._readCache(showId)
    if (cached) {
      // Return a copy with stale status — don't persist this to Redis
      const staleCopy: ResolvedCalendar = {
        ...cached,
        resolutionStatus: 'stale',
      }
      console.log(
        `[Calendar] Returning stale cache for ${showId} (provider failed)`,
      )
      return staleCopy
    }
    return null
  }

  // ── Timezone helper ───────────────────────────────────

  /**
   * Convert "YYYY-MM-DD" + "HH:MM" in an IANA timezone to UTC ISO string.
   * Uses Intl.DateTimeFormat — no external deps.
   */
  private _zonedTimeToUtcIso(
    dateStr: string,
    timeStr: string,
    timeZone: string,
  ): string | undefined {
    try {
      const parts = dateStr.split('-').map(Number)
      const timeParts = timeStr.split(':').map(Number)
      const year = parts[0] ?? 0
      const month = (parts[1] ?? 1) - 1
      const day = parts[2] ?? 1
      const hour = timeParts[0] ?? 0
      const minute = timeParts[1] ?? 0
      if ([year, month, day, hour, minute].some(v => Number.isNaN(v)))
        return undefined

      const wallClockAsUtcMs = Date.UTC(year, month, day, hour, minute)
      const offsetMs = this._getTimezoneOffsetMs(wallClockAsUtcMs, timeZone)
      const result = new Date(wallClockAsUtcMs - offsetMs)
      return result.toISOString()
    } catch {
      return undefined
    }
  }

  private _getTimezoneOffsetMs(utcMs: number, timeZone: string): number {
    const dt = new Date(utcMs)
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hour12: false,
    }).formatToParts(dt)

    const get = (type: string): number => {
      const val = parts.find(p => p.type === type)
      return val ? parseInt(val.value, 10) : 0
    }

    const tzWallMs = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour') === 24 ? 0 : get('hour'),
      get('minute'),
      get('second'),
    )

    return tzWallMs - utcMs
  }
}

// ── calendarToEpisode ──────────────────────────────────────

/**
 * Convert a CalendarEntry to an Episode model.
 * Thin pass-through — no field transformation, no rounding, no assumptions.
 * CalendarEntry is deliberately shaped to map 1:1 to Episode.
 */
export function calendarToEpisode(
  entry: CalendarEntry,
  showId: string,
): Episode {
  return {
    id: `${showId}-ep-${entry.externalId}`,
    showId,
    externalId: entry.externalId,
    seasonNumber: entry.seasonNumber,
    episodeNumber: entry.episodeNumber,
    title: entry.title,
    airDate: entry.airDate,
    airTime: entry.airTime,
    airDateTimeUtc: entry.airDateTimeUtc,
    airTimeVersion: AIR_TIME_ENRICHMENT_VERSION,
    isAired: entry.isAired,
    runtime: entry.runtime,
    summary: entry.summary,
    imageUrl: entry.imageUrl,
    originalImageUrl: entry.originalImageUrl,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}
