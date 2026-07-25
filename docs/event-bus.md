# Event Bus

## Overview

The event bus provides a typed publish-subscribe mechanism for decoupled communication between services. Instead of service A calling service B directly, service A emits an event and any number of handlers respond.

## Why an Event Bus?

Without events:

```ts
// Tight coupling — scheduler must know about logging, metrics, webhooks
class Scheduler {
  async processTick() {
    await logger.log('tick started')
    await metrics.increment('tick')
    await webhook.notify('tick')
    // ... actual logic ...
  }
}
```

With events:

```ts
// Loose coupling — scheduler only publishes one event
class Scheduler {
  async processTick() {
    await this.doWork()
    await eventBus.emit('schedule:tick', { processed, created, errors })
  }
}

// Handlers are registered separately
eventBus.onAny(createLogEventHandler())
eventBus.onAny(createMetricsEventHandler())
eventBus.on('post:failed', createDiscordWebhookHandler())
```

## Usage

### Publishing an event

```ts
import { eventBus, createEvent } from '../events/EventBus.ts'

await eventBus.emit(createEvent('post:published', {
  postId: 'abc-123',
  redditPostId: 't3_xyz',
  subreddit: 'r/myshow',
}))
```

### Subscribing to events

```ts
import { eventBus } from '../events/EventBus.ts'

// Subscribe to a specific event
eventBus.on('post:failed', async (event) => {
  const { postId, error } = event.payload
  await notifyModerators(`Post ${postId} failed: ${error}`)
})

// Subscribe to ALL events (for logging, metrics)
eventBus.onAny(async (event) => {
  logger.info(`[${event.name}]`, event.payload)
})
```

## Event Flow

```
Show Added
      │
      ▼
Episode Sync Started
      │
      ▼
Episodes Synced ──────► LogEventHandler   (writes to log)
      │                  MetricsEventHandler (counts events)
      ▼
Posts Scheduled ───────► LogEventHandler
      │                  MetricsEventHandler
      ▼
Post Published ────────► LogEventHandler
      │                  MetricsEventHandler
      │                  DiscordWebhook (if configured)
      ▼
Post Failed ───────────► LogEventHandler
                         MetricsEventHandler
                         DiscordWebhook (if configured)
                         NotificationHandler
```

## Event Types

| Event Name | When | Payload |
|---|---|---|
| `show:added` | Show tracked | `{showId, title, source}` |
| `show:removed` | Show untracked | `{showId, title}` |
| `episode:synced` | Episode data refreshed | `{showId, count}` |
| `episode:discovered` | New episode found | `{showId, season, episode, airDate}` |
| `post:scheduled` | Post queued | `{showId, episodeId, scheduledAt}` |
| `post:publishing` | Post about to be created | `{postId, subreddit}` |
| `post:published` | Post created on Reddit | `{postId, redditPostId}` |
| `post:failed` | Post creation failed | `{postId, error, retryCount}` |
| `post:retrying` | Post will be retried | `{postId, retryNumber, maxRetries}` |
| `post:cancelled` | Post cancelled by user | `{postId, reason}` |
| `schedule:tick` | Scheduler tick completed | `{processed, created, errors}` |
| `settings:updated` | Settings changed | `{subreddit, changedKeys}` |
| `provider:unavailable` | Provider health check failed | `{provider, error}` |

## Correlation IDs

Every event carries a `correlationId` that traces a workflow across multiple events. For example, a single show sync operation might produce:

```
correlationId: "abc-123"
  → episode:synced     (source: SyncWorker)
  → episode:discovered (source: EpisodeWorker)
  → post:scheduled     (source: ScheduleService)
  → post:published     (source: RedditPostService)
```

This makes it trivial to answer "what happened to this episode?" by querying all events with the same correlation ID.