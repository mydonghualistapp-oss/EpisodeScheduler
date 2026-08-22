/**
 * Best-effort inference of a franchise season from a show title.
 *
 * Many sequel entries are their own "season 1" internally but carry the
 * franchise season in their title ("Slay The Gods 2", "Slay The Gods II",
 * "Tower of God Season 2"). This detects that number so the app can render
 * S2E… and display "Season 2" without manual configuration.
 *
 * Deliberately conservative: large trailing numbers that look like years
 * ("1883") or other counts ("The 100") are ignored.
 */
function romanToNumber(s: string): number | undefined {
  const map: Record<string, number> = {
    i: 1,
    v: 5,
    x: 10,
    l: 50,
    c: 100,
    d: 500,
    m: 1000,
  }
  let total = 0
  let prev = 0
  for (let i = s.length - 1; i >= 0; i--) {
    const v = map[s[i]!]
    if (!v) return undefined
    if (v < prev) total -= v
    else {
      total += v
      prev = v
    }
  }
  return total > 0 ? total : undefined
}

/** Valid range for a detected season number. */
function plausible(n: number): boolean {
  return Number.isInteger(n) && n >= 2 && n <= 15
}

export function detectSeasonFromTitle(title: string): number | undefined {
  if (!title) return undefined

  // Ordinal + Season — "5th Season", "2nd Season", "3rd Season"
  const ordinalSeason = title.match(
    /\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b/i,
  )
  if (ordinalSeason) {
    const n = Number(ordinalSeason[1])
    if (plausible(n)) return n
  }

  // "Tower of God Season 2" / "Show S2"
  const seasonMatch = title.match(/\b(?:season|s)\s*(\d{1,2})\b/i)
  if (seasonMatch) {
    const n = Number(seasonMatch[1])
    if (plausible(n)) return n
  }

  // Number before a colon/dash subtitle separator — "Soul Land 2: The Peerless
  // Tang Clan" → 2. Very common in anime/donghua franchise numbering.
  const colonMatch = title.match(/\s(\d{1,2})\s*[:–—-]/)
  if (colonMatch) {
    const n = Number(colonMatch[1])
    if (plausible(n)) return n
  }

  // Trailing Arabic numeral — "Slay The Gods 2" → 2. Requires whitespace
  // before the number so years/IDs like "1883", "9-1-1", "The 100" don't match.
  const arabicMatch = title.match(/\s(\d{1,2})\s*$/)
  if (arabicMatch) {
    const n = Number(arabicMatch[1])
    if (plausible(n)) return n
  }

  // Trailing Roman numeral — "Slay The Gods II" → 2.
  const romanMatch = title.match(/\s([ivxlcdm]+)\s*$/i)
  if (romanMatch) {
    const n = romanToNumber(romanMatch[1]!.toLowerCase())
    if (n !== undefined && plausible(n)) return n
  }

  return undefined
}
