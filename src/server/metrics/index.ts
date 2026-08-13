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
 */
export class MetricsRegistry {
  private counters: Map<string, number> = new Map()
  private gauges: Map<string, number> = new Map()
  private timings: Map<string, number[]> = new Map()

  /** Reset all metrics (for test isolation or periodic reset). */
  reset(): void {
    this.counters.clear()
    this.gauges.clear()
    this.timings.clear()
  }

  /** Increment a counter metric by a given value (default 1). */
  incrementCounter(name: string, value: number = 1): void {
    const current = this.counters.get(name) ?? 0
    this.counters.set(name, current + value)
  }

  /** Set a gauge metric to a specific value. */
  setGauge(name: string, value: number): void {
    this.gauges.set(name, value)
  }

  /** Record a timing duration in milliseconds. */
  recordTiming(name: string, durationMs: number): void {
    if (!this.timings.has(name)) {
      this.timings.set(name, [])
    }
    this.timings.get(name)!.push(durationMs)
  }

  /** Get the current value of a counter. */
  getCounter(name: string): number {
    return this.counters.get(name) ?? 0
  }

  /** Get the current value of a gauge. */
  getGauge(name: string): number {
    return this.gauges.get(name) ?? 0
  }

  /** Get average timing for a metric (or 0 if no samples). */
  getAverageTiming(name: string): number {
    const samples = this.timings.get(name)
    if (!samples || samples.length === 0) return 0
    return samples.reduce((a, b) => a + b, 0) / samples.length
  }

  /** Get all counter values as a plain object. */
  getAllCounters(): Record<string, number> {
    return Object.fromEntries(this.counters)
  }

  /** Get all gauge values as a plain object. */
  getAllGauges(): Record<string, number> {
    return Object.fromEntries(this.gauges)
  }

  /** Export all metrics as a JSON-serializable object. */
  export(): {
    counters: Record<string, number>
    gauges: Record<string, number>
    timings: Record<string, {avg: number; count: number}>
  } {
    const timings: Record<string, {avg: number; count: number}> = {}
    for (const [name, samples] of this.timings) {
      timings[name] = {
        avg: samples.reduce((a, b) => a + b, 0) / samples.length,
        count: samples.length,
      }
    }

    return {
      counters: this.getAllCounters(),
      gauges: this.getAllGauges(),
      timings,
    }
  }
}

/** Singleton metrics registry. */
export const metrics = new MetricsRegistry()
