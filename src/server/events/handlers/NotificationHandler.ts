/**
 * Event handler that routes scheduler events to moderator notifications.
 *
 * Subscribes to the events documented in the event-bus design:
 *   post:failed           → notifyFailedPosts
 *   schedule:changed      → notifyScheduleChanges
 *   provider:unavailable  → notifyProviderOutages
 *
 * The underlying NotificationService is best-effort, so handler failures are
 * logged and never propagate to the event bus.
 */
import {NotificationService} from '../../services/NotificationService.ts'
import {StorageService} from '../../services/storage/StorageService.ts'
import {eventBus} from '../EventBus.ts'
import type {AppEvent} from '../types.ts'

let notificationService: NotificationService | null = null
function getNotificationService(): NotificationService {
  notificationService ??= new NotificationService(new StorageService())
  return notificationService
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '')
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}

/** Subscribe the notification handler to the relevant events. Idempotent. */
export function registerNotificationHandlers(): void {
  eventBus.on('post:failed', async (event: AppEvent) => {
    const p = event.payload
    await getNotificationService().notifyPostFailed(str(p.subreddit), {
      postId: str(p.postId),
      title: str(p.title ?? 'Unknown post'),
      episodeNumber: num(p.episodeNumber),
      status: str(p.status ?? 'failed'),
      error: str(p.error || undefined),
      retryCount: num(p.retryCount) ?? 0,
      maxRetries: num(p.maxRetries) ?? 3,
    })
  })

  eventBus.on('schedule:changed', async (event: AppEvent) => {
    const p = event.payload
    await getNotificationService().notifyScheduleChange(str(p.subreddit), {
      showTitle: str(p.showTitle ?? 'Unknown show'),
      seasonNumber: num(p.seasonNumber),
      episodeNumber: num(p.episodeNumber),
      oldAirDateTimeUtc: str(p.oldAirDateTimeUtc || undefined),
      newAirDateTimeUtc: str(p.newAirDateTimeUtc || undefined),
    })
  })

  eventBus.on('provider:unavailable', async (event: AppEvent) => {
    const p = event.payload
    await getNotificationService().notifyProviderOutage(str(p.subreddit), {
      provider: str(p.provider ?? 'unknown'),
      showTitle: str(p.showTitle || undefined),
      error: str(p.error || undefined),
    })
  })
}
