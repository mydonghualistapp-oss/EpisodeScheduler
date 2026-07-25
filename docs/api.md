# API Reference

Version: v1

Base path: `/api/v1`

## Shows

### Search for shows

```
GET /api/v1/shows/search?q={query}
```

Searches for shows across all registered providers.

**Example:**
```
GET /api/v1/shows/search?q=Attack on Titan
```

**Response:**
```json
[
  {
    "externalId": "12345",
    "title": "Attack on Titan",
    "year": 2013,
    "imageUrl": "https://...",
    "summary": "...",
    "network": "NHK",
    "status": "Ended"
  }
]
```

### Get show details

```
GET /api/v1/shows/:id
```

### Get show episodes

```
GET /api/v1/shows/:id/episodes
```

---

## Schedule

### Get upcoming scheduled posts

```
GET /api/v1/schedule/upcoming?limit=20
```

### Cancel a scheduled post

```
POST /api/v1/schedule/:postId/cancel
```

### Retry a failed post

```
POST /api/v1/schedule/:postId/retry
```

---

## Settings

### Get subreddit settings

```
GET /api/v1/settings?subreddit={name}
```

### Update subreddit settings

```
PUT /api/v1/settings
```

### Reset settings to defaults

```
DELETE /api/v1/settings?subreddit={name}
```

---

## Events

The internal event bus publishes typed events. These are not HTTP endpoints but are used for logging, metrics, and integrations.

### Events

| Event | Payload | Triggered by |
|---|---|---|
| `show:added` | `{showId, title, source}` | Search → Select show |
| `show:removed` | `{showId, title}` | Remove from tracking |
| `episode:synced` | `{showId, count}` | SyncWorker completes |
| `episode:discovered` | `{showId, season, episode, airDate}` | EpisodeWorker finds new episode |
| `post:scheduled` | `{showId, episodeId, scheduledAt}` | ScheduleWorker queues post |
| `post:publishing` | `{postId, subreddit}` | About to post to Reddit |
| `post:published` | `{postId, redditPostId}` | Reddit post created |
| `post:failed` | `{postId, error, retryCount}` | Post creation failed |
| `post:retrying` | `{postId, retryNumber, maxRetries}` | Post will be retried |
| `post:cancelled` | `{postId, reason}` | Post cancelled by user |
| `schedule:tick` | `{processed, created, errors}` | SchedulerJob tick completed |
| `settings:updated` | `{subreddit, changedKeys}` | Settings changed |
| `provider:unavailable` | `{provider, error}` | Provider health check failed |

### Subscribing to events

```ts
import { eventBus } from './events/EventBus.ts'

eventBus.on('post:published', async (event) => {
  console.log(`Post published: ${event.correlationId}`)
  console.log(`Reddit ID: ${event.payload.redditPostId}`)
})

// Subscribe to ALL events
eventBus.onAny(async (event) => {
  logger.info(`[${event.name}]`, event.payload)
})
```

## Data Models

See `src/shared/models/` for complete TypeScript interfaces:

- `Show` — TV show metadata
- `Episode` — Single episode
- `TrackedShow` — Show + subreddit tracking config
- `ScheduledPost` — Post with state machine
- `AppSettings` — Subreddit-level configuration