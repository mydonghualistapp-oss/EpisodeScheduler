/**
 * Metrics collection for observability.
 * Tracks counters, gauges, and timing data for the application.
 *
 * Collected metrics:
 *   - shows.tracked          (gauge — how many shows are being tracked)
 *   - episodes.synced        (counter — total episodes synced)
 *   - posts.scheduled        (counter — total posts scheduled)
 *   - posts.published        (counter — total posts published)
 *   - posts.failed           (counter — total post failures)
 *   - schedule.tick.duration (histogram — how long each tick takes)
 *   - provider.availability  (gauge — 1 if provider is available)
 *
 * TODO: Implement metric counters and gauges.
 * TODO: Implement a /metrics endpoint for Prometheus scraping.
 * TODO: Implement histogram/timing support.
 */
export class MetricsRegistry {
  // TODO: Add counter(name) — increment by 1
  // TODO: Add gauge(name, value) — set current value
  // TODO: Add timing(name, durationMs) — record duration
  // TODO: Implement export() for /metrics endpoint

  /** Increment a counter metric. */
  incrementCounter(_name: string, _value?: number): void {
    // TODO: Track counter in memory with periodic reset
  }

  /** Set a gauge metric. */
  setGauge(_name: string, _value: number): void {
    // TODO: Track gauge value
  }

  /** Record a timing duration. */
  recordTiming(_name: string, _durationMs: number): void {
    // TODO: Track histogram/timing data
  }
}

/** Singleton metrics registry. */
export const metrics = new MetricsRegistry()