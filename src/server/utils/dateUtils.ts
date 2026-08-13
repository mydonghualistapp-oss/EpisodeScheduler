/**
 * Date and time utility functions for the server.
 * Provides timezone-aware formatting for episode air times in discussion posts.
 */

/**
 * Format a date string to a human-readable local time string in a given IANA
 * timezone (e.g. "Monday, August 5, 2024 at 10:00 PM EDT").
 *
 * @param iso - ISO 8601 date string (e.g. "2024-08-05" or "2024-08-05T22:00:00Z")
 * @param timeZone - IANA timezone name (e.g. "America/New_York", "UTC")
 * @returns Formatted date string in the target timezone
 */
export function formatDateInTimezone(iso: string, timeZone: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone,
    })
  } catch {
    // If the timezone is invalid, fall back to UTC
    return new Date(iso).toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    })
  }
}

/**
 * Format a time string (HH:mm) in a given IANA timezone.
 * When a precise UTC instant (airDateTimeUtc) is available it is used directly —
 * converting an absolute instant to any timezone is always correct. Otherwise
 * falls back to combining the date part of `iso` with `airTime`.
 *
 * @param iso - ISO 8601 date or datetime string
 * @param airTime - Optional air time string (e.g. "21:00")
 * @param timeZone - IANA timezone name
 * @param airDateTimeUtc - Optional precise UTC ISO instant to format
 * @returns Formatted time string like "9:00 PM EDT" or "21:00 UTC"
 */
export function formatTimeInTimezone(
  iso: string,
  airTime: string | undefined,
  timeZone: string,
  airDateTimeUtc?: string,
): string {
  try {
    if (airDateTimeUtc) {
      return new Date(airDateTimeUtc).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone,
        timeZoneName: 'short',
      })
    }
    const date = new Date(iso)
    if (airTime) {
      // If we have the air time separately, use the date part and combine with time
      const [h, m] = airTime.split(':').map(Number)
      const combined = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        h ?? 0,
        m ?? 0,
      )
      return combined.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone,
        timeZoneName: 'short',
      })
    }
    return date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    })
  } catch {
    return airTime ?? ''
  }
}

/** Validate a basic ISO 8601 date string. */
export function isValidISODate(dateStr: string): boolean {
  return !Number.isNaN(Date.parse(dateStr))
}
