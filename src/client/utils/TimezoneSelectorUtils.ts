/**
 * Utility class for comprehensive IANA timezone selector.
 * Provides timezone list generation, friendly labels, and UTC offset formatting.
 */
export class TimezoneSelectorUtils {
  private static cachedZones: string[] | null = null
  private static readonly COMMON_ZONES = [
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Paris',
    'Europe/Berlin',
    'Asia/Tokyo',
    'Asia/Seoul',
    'Asia/Shanghai',
    'Africa/Nairobi',
    'Africa/Kampala',
    'Australia/Sydney',
  ]

  /**
   * Get all available IANA timezone identifiers.
   * Uses Intl.supportedValuesOf('timeZone') if available, otherwise falls back to common zones.
   */
  static getAllTimezones(): string[] {
    if (TimezoneSelectorUtils.cachedZones)
      return TimezoneSelectorUtils.cachedZones

    try {
      // Modern runtime support - provides comprehensive list
      if (
        typeof Intl !== 'undefined' &&
        typeof Intl.supportedValuesOf === 'function'
      ) {
        const zones = Intl.supportedValuesOf('timeZone') as string[]
        TimezoneSelectorUtils.cachedZones =
          TimezoneSelectorUtils.sortAndFilterTimezones(zones)
        return TimezoneSelectorUtils.cachedZones
      }
    } catch {
      // Fallback if Intl.supportedValuesOf is not available
    }

    // Fallback: use common zones + known IANA zones
    TimezoneSelectorUtils.cachedZones = TimezoneSelectorUtils.COMMON_ZONES
    return TimezoneSelectorUtils.cachedZones
  }

  /**
   * Sort timezones by region and filter out deprecated/legacy zones.
   */
  private static sortAndFilterTimezones(zones: string[]): string[] {
    // Filter out known deprecated/legacy zones
    const deprecated = new Set([
      'US/Eastern',
      'US/Central',
      'US/Mountain',
      'US/Pacific',
      'US/Alaska',
      'US/Hawaii',
      'US/Samoa',
      'US/Chamorro',
      'US/Michigan',
      'US/Indiana-Starke',
      'US/Arizona',
      'US/East-Indiana',
      'Europe/Belfast',
      'Etc/GMT+0',
      'Etc/GMT-0',
      'Etc/GMT0',
    ])

    const filtered = zones.filter(z => !deprecated.has(z))

    // Sort by region, then by city name
    return filtered.sort((a, b) => {
      const [regionA, ...partsA] = a.split('/')
      const [regionB, ...partsB] = b.split('/')

      if (regionA! !== regionB!) {
        return regionA!.localeCompare(regionB!)
      }

      const cityA = partsA.join('/').replace(/_/g, ' ')
      const cityB = partsB.join('/').replace(/_/g, ' ')
      return cityA.localeCompare(cityB)
    })
  }

  /**
   * Get a friendly display label for a timezone.
   * Examples:
   *   Africa/Kampala → Kampala
   *   America/New_York → New York
   *   UTC → UTC
   */
  static getFriendlyLabel(timezone: string): string {
    if (timezone === 'UTC') return 'UTC'

    const parts = timezone.split('/')
    if (parts.length === 1) return timezone.replace(/_/g, ' ')

    // Get the last part (city/region name)
    const lastPart = parts[parts.length - 1]
    return lastPart!.replace(/_/g, ' ')
  }

  /**
   * Get the UTC offset for a timezone in the format +03:00 or -04:00.
   * Dynamically calculated based on current date to handle DST.
   */
  static getUtcOffset(timezone: string): string {
    try {
      const now = new Date()
      const options: Intl.DateTimeFormatOptions = {
        timeZone: timezone,
        timeZoneName: 'longOffset',
      }

      const formatter = new Intl.DateTimeFormat('en-US', options)
      const parts = formatter.formatToParts(now)

      // Extract offset from timeZoneName part (e.g., "GMT+3" or "GMT+3:00")
      const tzPart = parts.find(p => p.type === 'timeZoneName')
      if (tzPart) {
        const match = tzPart.value.match(/GMT([+-]\d+(?::\d+)?)/i)
        if (match) {
          const offset = match[1]!
          // Ensure format is ±HH:MM
          if (offset.includes(':')) {
            return offset.startsWith('+') || offset.startsWith('-')
              ? offset
              : `+${offset}`
          }
          // Convert ±HH to ±HH:00
          const sign = offset.startsWith('-') ? '-' : '+'
          const hours = offset.replace(/[+-]/, '')
          return `${sign}${hours.padStart(2, '0')}:00`
        }
      }

      // Fallback: calculate from getTimezoneOffset
      const utcDate = new Date(now.toLocaleString('en-US', {timeZone: 'UTC'}))
      const tzDate = new Date(now.toLocaleString('en-US', {timeZone: timezone}))
      const offsetMinutes = (tzDate.getTime() - utcDate.getTime()) / 60_000

      const sign = offsetMinutes >= 0 ? '+' : '-'
      const absMinutes = Math.abs(offsetMinutes)
      const hours = Math.floor(absMinutes / 60)
      const minutes = absMinutes % 60

      return `${sign}${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`
    } catch {
      return '+00:00'
    }
  }

  /**
   * Clear the cached timezone list (useful for testing).
   */
  static clearCache(): void {
    TimezoneSelectorUtils.cachedZones = null
  }
}
