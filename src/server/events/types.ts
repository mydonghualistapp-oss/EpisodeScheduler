/**
 * Type definitions for the event system.
 * Each event has a name and typed payload.
 */

/** All possible event names in the system. */
export type EventName =
  | 'show:added'
  | 'show:removed'
  | 'show:synced'
  | 'episode:synced'
  | 'episode:discovered'
  | 'episodes:synced'
  | 'schedule:changed'
  | 'post:scheduled'
  | 'post:publishing'
  | 'post:published'
  | 'post:failed'
  | 'post:retrying'
  | 'post:cancelled'
  | 'post:archived'
  | 'schedule:tick'
  | 'settings:updated'
  | 'provider:unavailable'
  | 'sync:completed'
  | 'cleanup:completed'

/** Base event structure with metadata. */
export interface AppEvent {
  /** The event name/type. */
  name: EventName

  /** ISO 8601 timestamp of when the event was created. */
  timestamp: string

  /** Unique correlation ID to trace an event through the system. */
  correlationId: string

  /** The event-specific payload. */
  payload: Record<string, unknown>

  /** Optional source service that emitted the event. */
  source?: string
}

/** Event handler function signature. */
export type EventHandler = (event: AppEvent) => Promise<void>

/** Helper to create a typed event. */
export function createEvent(
  name: EventName,
  payload: Record<string, unknown>,
  correlationId?: string,
): AppEvent {
  return {
    name,
    timestamp: new Date().toISOString(),
    correlationId: correlationId ?? crypto.randomUUID(),
    payload,
  }
}
