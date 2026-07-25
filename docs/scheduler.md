# Scheduler

## Overview

The scheduler is the core engine that drives the app. It runs on a periodic tick and orchestrates the entire workflow from episode discovery to Reddit post creation.

## Tick Cycle

```
Schedule Tick
      │
      ├── EpisodeWorker.discoverNewEpisodes()
      │     └── For each tracked show:
      │           ├── Query provider for upcoming episodes
      │           ├── Compare with last processed
      │           └── Create ScheduledPost (status: pending)
      │
      ├── SyncWorker.syncTrackedShows()
      │     └── Refresh episode data from providers
      │
      ├── PostRepository.getDuePosts()
      │     └── Query: status = 'scheduled' AND scheduledAt <= now
      │
      └── For each due post:
            ├── Transition: scheduled → posting
            ├── Call RedditPostService.createDiscussionPost()
            ├── If success: posting → posted
            ├── If failure and retries remain: posting → retrying
            └── If failure and retries exhausted: posting → failed
```

## Tick Interval

The scheduler runs every `scheduleCheckIntervalMinutes` (default: 15 minutes). This can be configured per subreddit via `AppSettings`.

## Workers

### EpisodeWorker
- **Purpose**: Find new episodes that need discussion threads
- **Logic**: For each active tracked show, query the provider for upcoming episodes, compare against `lastProcessedSeason`/`lastProcessedEpisode`, create pending `ScheduledPost` records for any new episodes
- **Frequency**: Every tick

### SyncWorker
- **Purpose**: Refresh episode data from providers
- **Logic**: For each tracked show, re-fetch episode data from the provider and upsert into `EpisodeRepository`
- **Frequency**: Every tick (or less frequently if caching is implemented)

### CleanupWorker
- **Purpose**: Maintenance tasks
- **Logic**: Archive old posted posts, clean up failed records, remove orphaned episodes
- **Frequency**: Every Nth tick (e.g., every 4 hours)

## Post Lifecycle

```
                         ┌─────────────────┐
                         │    Pending      │
                         │  (discovered)   │
                         └────────┬────────┘
                                  │ scheduled
                                  ▼
                         ┌─────────────────┐
                         │   Scheduled     │
                         │  (queued for    │
                         │   posting time) │
                         └────────┬────────┘
                                  │ scheduledAt <= now
                                  ▼
                         ┌─────────────────┐
                         │   Posting       │
                         │ (in-flight to   │
                         │   Reddit API)   │
                         └───┬─────┬───────┘
                    ┌────────┘     └────────┐
                    ▼                       ▼
            ┌──────────────┐      ┌──────────────────┐
            │   Posted     │      │   Retrying       │
            │ (success!)   │      │ (failed, will    │
            └───────┬──────┘      │  retry)          │
                    │             └────────┬─────────┘
                    │              ┌───────┘
                    │              ▼
                    │      ┌──────────────┐
                    │      │   Failed     │
                    │      │ (exhausted   │
                    │      │  retries)    │
                    │      └──────────────┘
                    ▼
            ┌──────────────┐
            │  Archived    │
            │ (historical) │
            └──────────────┘
```

## Manual Actions

Moderators can:

- **Cancel** a pending/scheduled post
- **Retry** a failed post
- **Trigger** an immediate schedule tick