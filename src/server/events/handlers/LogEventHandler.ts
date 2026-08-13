/**
 * Event handler that logs all events to the console.
 * Subscribe to ALL events via eventBus.onAny() for a full audit trail.
 *
 * This gives you the traceability to answer:
 *   "Episode 14 never posted."
 *     → 11:00 episode:synced
 *     → 11:01 post:scheduled
 *     → 11:02 post:failed — "Flair not found"
 *
 * TODO: Implement structured JSON logging output.
 * TODO: Implement log level filtering (info, warn, error per event type).
 */
import type {AppEvent} from '../types.ts'

export function createLogEventHandler() {
  return async (event: AppEvent): Promise<void> => {
    // TODO: Format event as structured log entry
    // TODO: Write to log file or external logging service
    console.log(
      `[EVENT] ${event.timestamp} | ${event.name} | ${event.correlationId}`,
      event.payload,
    )
  }
}
