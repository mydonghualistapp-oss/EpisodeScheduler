/**
 * Event handler that tracks counts and timing of events for metrics.
 * Subscribe to ALL events to collect:
 *   - Event counts (how many posts were published today)
 *   - Timing between events (time from scheduled to published)
 *   - Error rates (post:failed / post:published ratio)
 *
 * TODO: Implement in-memory counters with periodic flush.
 * TODO: Implement Prometheus-compatible metric output.
 * TODO: Implement latency tracking between correlated events.
 */
import type {AppEvent} from '../types.ts'

export function createMetricsEventHandler() {
  return async (event: AppEvent): Promise<void> => {
    // TODO: Increment counter for event name
    // TODO: Track timing if event has correlationId matching a start event
    // TODO: Export metrics to /metrics endpoint
    void event // Placeholder: event consumed
  }
}