/**
 * Event handler that listens for all events and updates metrics accordingly.
 * Subscribes to all events via eventBus.onAny().
 */

import {metrics} from '../../metrics/index.ts'
import type {AppEvent} from '../types.ts'

export async function handleMetricsEvent(event: AppEvent): Promise<void> {
  switch (event.name) {
    case 'show:added':
      metrics.incrementCounter('shows.added')
      break
    case 'show:removed':
      metrics.incrementCounter('shows.removed')
      break
    case 'episodes:synced':
      metrics.incrementCounter(
        'episodes.synced',
        (event.payload.count as number) ?? 1,
      )
      break
    case 'episode:discovered':
      metrics.incrementCounter('episodes.discovered')
      break
    case 'post:scheduled':
      metrics.incrementCounter('posts.scheduled')
      break
    case 'post:published':
      metrics.incrementCounter('posts.published')
      break
    case 'post:failed':
      metrics.incrementCounter('posts.failed')
      break
    case 'post:retrying':
      metrics.incrementCounter('posts.retrying')
      break
    case 'post:cancelled':
      metrics.incrementCounter('posts.cancelled')
      break
    case 'schedule:tick':
      metrics.incrementCounter('schedule.ticks')
      break
    case 'provider:unavailable':
      metrics.incrementCounter('provider.unavailable')
      break
  }
}
