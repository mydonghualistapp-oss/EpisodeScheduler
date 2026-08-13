/**
 * Telemetry system for capturing structured signal data.
 * Provides event tracing, dependency tracking, and performance monitoring.
 *
 * Telemetry is the layer above metrics:
 *   - **Logging**:  "Post 123 failed"
 *   - **Metrics**:  posts.failed = 5
 *   - **Telemetry**: Trace showing provider → scheduler → post → Reddit API → failure reason
 */
interface Span {
  name: string
  startTime: number
  endTime: number | null
  attributes: Record<string, unknown>
  children: Span[]
  parent: Span | null
}

export class Tracer {
  private currentSpan: Span | null = null
  private traces: Span[] = []

  /** Create a trace span for an operation. */
  createSpan(name: string, attributes?: Record<string, unknown>): Span {
    const span: Span = {
      name,
      startTime: Date.now(),
      endTime: null,
      attributes: attributes ?? {},
      children: [],
      parent: this.currentSpan,
    }

    if (this.currentSpan) {
      this.currentSpan.children.push(span)
    }

    this.currentSpan = span
    return span
  }

  /** Add an event to the current span. */
  addSpanEvent(
    span: Span,
    eventName: string,
    eventAttributes?: Record<string, unknown>,
  ): void {
    // Store as a child span with zero duration
    span.children.push({
      name: `event:${eventName}`,
      startTime: Date.now(),
      endTime: Date.now(),
      attributes: eventAttributes ?? {},
      children: [],
      parent: span,
    })
  }

  /** End a span, recording its duration. */
  endSpan(span: Span): void {
    span.endTime = Date.now()
    this.currentSpan = span.parent

    // If this was a root span, archive it
    if (!span.parent) {
      this.traces.push(span)
      // Keep only last 100 traces in memory
      if (this.traces.length > 100) {
        this.traces = this.traces.slice(-100)
      }
    }
  }

  /** Get the duration of a completed span in ms. */
  getSpanDuration(span: Span): number {
    if (span.endTime === null) return Date.now() - span.startTime
    return span.endTime - span.startTime
  }

  /** Get recent traces for debugging/display. */
  getRecentTraces(limit: number = 10): Span[] {
    return this.traces.slice(-limit)
  }

  /** Clear all stored traces. */
  reset(): void {
    this.traces = []
    this.currentSpan = null
  }
}

export const tracer = new Tracer()
