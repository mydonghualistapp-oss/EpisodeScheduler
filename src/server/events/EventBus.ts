/**
 * Typed event bus for publish-subscribe communication between services.
 * Services publish events instead of calling each other directly.
 *
 * Event flow example:
 *   ShowAdded → EpisodeSynced → PostScheduled → PostPublished
 *                                              → PostFailed
 *
 * This pattern enables:
 *   - Logging (subscribe to all events for audit trail)
 *   - Analytics (count events by type)
 *   - Metrics (track timing between events)
 *   - Notifications (Discord webhooks on PostFailed)
 *   - Observability (full event trace per show/episode)
 *
 * TODO: Implement async subscriber execution.
 * TODO: Implement dead-letter queue for failed handlers.
 * TODO: Implement event replay for recovery scenarios.
 */
import type {AppEvent, EventHandler, EventName} from './types.ts'

export class EventBus {
  private subscribers: Map<EventName, Set<EventHandler>> = new Map()
  private globalSubscribers: Set<EventHandler> = new Set()

  /** Subscribe to a specific event type. */
  on(eventName: EventName, handler: EventHandler): void {
    if (!this.subscribers.has(eventName)) {
      this.subscribers.set(eventName, new Set())
    }
    this.subscribers.get(eventName)!.add(handler)
  }

  /** Subscribe to ALL events (useful for logging, metrics). */
  onAny(handler: EventHandler): void {
    this.globalSubscribers.add(handler)
  }

  /** Unsubscribe a specific handler from an event. */
  off(eventName: EventName, handler: EventHandler): void {
    this.subscribers.get(eventName)?.delete(handler)
  }

  /** Publish an event to all subscribers. */
  async emit(event: AppEvent): Promise<void> {
    // TODO: Execute subscribers concurrently with error isolation
    // TODO: Log event emission for observability
    // TODO: Measure timing between emit and completion

    // Global subscribers receive every event
    for (const handler of this.globalSubscribers) {
      try {
        await handler(event)
      } catch (err) {
        console.error(`[EventBus] Global handler error for ${event.name}:`, err)
      }
    }

    // Type-specific subscribers
    const typeSubscribers = this.subscribers.get(event.name)
    if (typeSubscribers) {
      for (const handler of typeSubscribers) {
        try {
          await handler(event)
        } catch (err) {
          console.error(`[EventBus] Handler error for ${event.name}:`, err)
        }
      }
    }
  }

  /** Remove all subscribers (for testing/cleanup). */
  clear(): void {
    this.subscribers.clear()
    this.globalSubscribers.clear()
  }
}

/** Singleton event bus instance for the application. */
export const eventBus = new EventBus()
