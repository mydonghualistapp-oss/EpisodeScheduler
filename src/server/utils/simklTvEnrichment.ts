/**
 * Cross-provider SIMKL TV enrichment.
 *
 * TVMaze and TVDB often lack accurate air times for streaming shows (Apple TV+,
 * Netflix, Hulu). SIMKL reliably provides `airs.time`, `airs.timezone`, and
 * `network` even for streaming-only series.
 *
 * This module matches a tracked show against SIMKL by title+year, then merges
 * the air-time slot into the existing `weeklyAirSlot` (if absent) and patches
 * the network/certification/country fields when the source provider left them
 * empty.
 *
 * Never throws. Returns true when the show record changed so the caller can
 * persist it.
 */
import type {TrackedShow} from '../../shared/models/TrackedShow.ts'
import {providerRegistry} from '../providers/ProviderRegistry.ts'
import {trackSimklRequest} from '../providers/simkl/SIMKLProvider.ts'
import {
  ENRICHMENT_TYPE,
  type EnrichmentStorage,
  runOrWait,
} from '../services/enrichment/EnrichmentGuard.ts'

const DAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

/** Cooldown tracker for SIMKL rate limits. After a 429, skip enrichment
 * for the same show for 15 minutes to avoid hammering the API. */
const rateLimitCooldown = new Map<string, number>()
const RATE_LIMIT_COOLDOWN_MS = 15 * 60_000 // 15 minutes

/** Cooldown tracker for shows with no SIMKL match. If SIMKL doesn't have
 * a show (e.g. still in development), don't retry for 6 hours. */
export const noMatchCooldown = new Map<string, number>()
const NO_MATCH_COOLDOWN_MS = 6 * 3600_000 // 6 hours

/** Convert SIMKL's "9:00 PM" / "12:00 AM" to 24-hour "21:00" / "00:00". */
function to24h(time12h: string): string {
  const m = time12h.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i)
  if (!m) return time12h // already 24h or unrecognised
  let h = parseInt(m[1]!, 10)
  const min = m[2]!
  const ampm = m[3]!.toUpperCase()
  if (ampm === 'AM' && h === 12) h = 0
  else if (ampm === 'PM' && h !== 12) h += 12
  return `${String(h).padStart(2, '0')}:${min}`
}

async function _doSimklTvEnrichment(
  trackedShow: TrackedShow,
): Promise<boolean> {
  const show = trackedShow.show

  // Skip completed shows — no need to enrich air times for ended shows.
  if (trackedShow.isComplete) return false

  // Only enrich Western TV shows — anime/donghua already have AnimeSchedule.
  const source = (show.source ?? '').toLowerCase()
  const lang = (show.language ?? '').toLowerCase()
  const isWestern = source === 'tvmaze' || source === 'tvdb' || lang === 'en'
  if (!isWestern) return false

  // Skip if we already have a weeklyAirSlot (AnimeSchedule already set it).
  if (show.weeklyAirSlot) return false

  // Respect rate-limit cooldown — don't hammer SIMKL after a 429.
  const cooldownUntil = rateLimitCooldown.get(show.id)
  if (cooldownUntil && Date.now() < cooldownUntil) return false

  // Respect no-match cooldown — SIMKL doesn't have this show yet.
  const noMatchUntil = noMatchCooldown.get(show.id)
  if (noMatchUntil && Date.now() < noMatchUntil) return false

  const showTitle = show.title?.trim()
  if (!showTitle) return false

  // The registry types providers through the shared IEpisodeProvider interface,
  // which doesn't expose provider-specific fields — SIMKL carries its client id.
  const simkl = providerRegistry.getProvider('SIMKL') as unknown as
    | {clientId: string}
    | undefined
  if (!simkl?.clientId) return false

  return _doSimklTvFetch(show, simkl, showTitle)
}

async function _doSimklTvFetch(
  show: TrackedShow['show'],
  simkl: {clientId: string},
  showTitle: string,
): Promise<boolean> {
  const clientId = simkl.clientId
  if (!clientId) return false

  const searchUrl = `https://api.simkl.com/search/tv?client_id=${encodeURIComponent(clientId)}&q=${encodeURIComponent(showTitle)}`
  if (!trackSimklRequest()) return false
  const searchRsp = await fetch(searchUrl, {
    signal: AbortSignal.timeout(10_000),
  })
  if (!searchRsp.ok) {
    if (searchRsp.status === 429) {
      rateLimitCooldown.set(show.id, Date.now() + RATE_LIMIT_COOLDOWN_MS)
      console.log(
        `[SimklTv] Rate limited for "${showTitle}" — backing off 15 min`,
      )
    } else {
      console.log(
        `[SimklTv] Search failed for "${showTitle}" (HTTP ${searchRsp.status})`,
      )
    }
    return false
  }
  const searchResults = (await searchRsp.json()) as Array<{
    title: string
    year: number
    ids: {simkl_id: number}
  }>
  if (!searchResults?.length) {
    noMatchCooldown.set(show.id, Date.now() + NO_MATCH_COOLDOWN_MS)
    console.log(
      `[SimklTv] No SIMKL results for "${showTitle}" — retrying in 6h`,
    )
    return false
  }

  // Prefer exact title + year match.
  const match =
    searchResults.find(
      r =>
        r.title?.toLowerCase() === showTitle.toLowerCase() &&
        (show.year ? r.year === show.year : true),
    ) ??
    searchResults.find(
      r => r.title?.toLowerCase() === showTitle.toLowerCase(),
    ) ??
    searchResults[0]

  if (!match?.ids?.simkl_id || !match.title) {
    noMatchCooldown.set(show.id, Date.now() + NO_MATCH_COOLDOWN_MS)
    console.log(
      `[SimklTv] No valid SIMKL match for "${showTitle}" — retrying in 6h`,
    )
    return false
  }
  console.log(
    `[SimklTv] Matched "${show.title}" → SIMKL #${match.ids.simkl_id} ("${match.title}" ${match.year})`,
  )

  let changed = false

  // Store SIMKL ID for attribution links.
  if (!show.simklId) {
    show.simklId = match.ids.simkl_id
    changed = true
  }

  // Fetch full show detail for air-time data.
  const detailUrl = `https://api.simkl.com/tv/${match.ids.simkl_id}?client_id=${encodeURIComponent(clientId)}`
  if (!trackSimklRequest()) return false
  const detailRsp = await fetch(detailUrl, {
    signal: AbortSignal.timeout(10_000),
  })
  if (!detailRsp.ok) {
    if (detailRsp.status === 429) {
      rateLimitCooldown.set(show.id, Date.now() + RATE_LIMIT_COOLDOWN_MS)
      console.log(
        `[SimklTv] Rate limited on detail for "${showTitle}" — backing off 15 min`,
      )
    } else {
      console.log(
        `[SimklTv] Detail fetch failed for SIMKL #${match.ids.simkl_id} (HTTP ${detailRsp.status})`,
      )
    }
    return false
  }
  const detail = (await detailRsp.json()) as {
    airs?: {day?: string; time?: string; timezone?: string}
    network?: string
    certification?: string
    country?: string
    runtime?: number
    status?: string
  }

  // ── Weekly air slot ──────────────────────────────────────────
  const airs = detail.airs
  if (airs?.day && airs?.time && airs?.timezone) {
    const weekday = DAYS[airs.day.toLowerCase()]
    const time24 = to24h(airs.time)
    if (weekday !== undefined && time24.includes(':')) {
      show.weeklyAirSlot = {
        weekday,
        time: time24,
        timezone: airs.timezone,
        lastValidatedAt: new Date().toISOString(),
      }
      changed = true
      console.log(
        `[SimklTv] Set weeklyAirSlot for "${show.title}": ` +
          `weekday=${weekday} time=${time24} tz=${airs.timezone}`,
      )
    }
  }

  // ── Network patch ────────────────────────────────────────────
  if (!show.network && detail.network) {
    show.network = detail.network
    changed = true
  }

  // ── Certification (TV-MA, TV-14, etc.) ──────────────────────
  if (!show.certification && detail.certification) {
    show.certification = detail.certification
    changed = true
  }

  // ── Country ──────────────────────────────────────────────────
  if (!show.country && detail.country) {
    show.country = detail.country
    changed = true
  }

  if (changed) {
    show.updatedAt = new Date()
  }
  return changed
}

export async function enrichShowFromSimklTv(
  trackedShow: TrackedShow,
  storage?: EnrichmentStorage,
): Promise<boolean> {
  return runOrWait(trackedShow, () => _doSimklTvEnrichment(trackedShow), {
    type: ENRICHMENT_TYPE.SIMKL_TV,
    storage,
  })
}
