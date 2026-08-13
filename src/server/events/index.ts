/**
 * Event system — publish-subscribe communication between services.
 *
 * Instead of:   serviceA.postScheduled() → serviceB.logPost()
 * Use events:   eventBus.emit('post:scheduled', payload)
 *               eventBus.on('post:scheduled', handler)
 *
 * This decouples producers from consumers and makes it trivial to add:
 *   - Logging          (subscribe to *all* events)
 *   - Metrics          (count events by type)
 *   - Notifications    (webhook on PostFailed)
 *   - Analytics        (track show popularity)
 *   - Audit trail      (replay events for debugging)
 */

export {EventBus, eventBus} from './EventBus.ts'
export type {AppEvent, EventHandler, EventName} from './types.ts'
export {createEvent} from './types.ts'
