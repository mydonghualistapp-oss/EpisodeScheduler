/**
 * Best-effort map of a show's home country (ISO 3166-1 alpha-2 code) to its
 * most likely primary broadcast IANA timezone. Used to display air times in
 * the show's local time (e.g. "6:00 PM GMT+8" for Chinese donghua) instead of
 * the subreddit's. Shared by the SIMKL and AniList providers.
 */
export function countryToTimezone(
  country: string | undefined,
): string | undefined {
  if (!country) return undefined
  const tz: Record<string, string> = {
    CN: 'Asia/Shanghai',
    JP: 'Asia/Tokyo',
    KR: 'Asia/Seoul',
    TW: 'Asia/Taipei',
    HK: 'Asia/Hong_Kong',
    TH: 'Asia/Bangkok',
    IN: 'Asia/Kolkata',
    US: 'America/New_York',
    CA: 'America/Toronto',
    GB: 'Europe/London',
    FR: 'Europe/Paris',
    DE: 'Europe/Berlin',
    ES: 'Europe/Madrid',
    IT: 'Europe/Rome',
    RU: 'Europe/Moscow',
    BR: 'America/Sao_Paulo',
    MX: 'America/Mexico_City',
    AU: 'Australia/Sydney',
    NZ: 'Pacific/Auckland',
  }
  return tz[country.toUpperCase()]
}
