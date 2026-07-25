# Architecture

## Overview

EpisodeScheduler is a Reddit Devvit app that automatically creates episode discussion threads for TV shows, anime, donghua, and other episodic content.

## Layered Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        Client                              │
│  components/  pages/  hooks/  services/  utils/  types/    │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTP (fetch)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                      API (v1/)                              │
│  shows.ts  schedule.ts  settings.ts                         │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                     Services                                │
│  SearchService  ScheduleService  SettingsService            │
│  RedditPostService                                          │
└────────────┬──────────────────────┬─────────────────────────┘
             │                      │
             ▼                      ▼
┌──────────────────────┐  ┌──────────────────────────┐
│    Repositories      │  │   ProviderRegistry       │
│  ShowRepository      │  │     │                    │
│  EpisodeRepository   │  │  TVMazeProvider          │
│  PostRepository      │  │  TMDBProvider            │
│  SettingsRepository  │  │  AniListProvider         │
└──────────┬───────────┘  └──────────────────────────┘
           │
           ▼
┌──────────────────────┐
│     Storage          │
│  Devvit Redis KV     │
└──────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                    Background Workers                       │
│  EpisodeWorker  SyncWorker  CleanupWorker                   │
│  SchedulerJob (orchestrator)                                │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                      Event Bus                              │
│  All services emit events. Handlers: Log, Metrics, Notify.  │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                    Formatters                                │
│  DiscussionFormatter  TitleFormatter  MarkdownFormatter     │
└─────────────────────────────────────────────────────────────┘
```

## Directory Layout

```
src/
├── client/          # Browser-side code (Devvit post UI)
│   ├── components/  # Reusable UI widgets
│   ├── pages/       # Full-page views (Dashboard, Search, Settings)
│   ├── hooks/       # React hooks (useApiClient)
│   ├── services/    # API client
│   ├── utils/       # Formatting, validation helpers
│   └── types/       # Client-only TypeScript types
│
├── server/          # Server-side code
│   ├── api/v1/      # Versioned HTTP endpoint handlers
│   ├── services/    # Business logic (schedule, search, posting)
│   ├── providers/   # External data source adapters (TVMaze, TMDB, AniList)
│   ├── repositories/# Data access layer (abstracts storage)
│   ├── jobs/        # Background job orchestrator
│   ├── workers/     # Specialized background task workers
│   ├── events/      # Typed pub-sub event system
│   │   └── handlers/# Event subscribers (logging, metrics)
│   ├── formatters/  # Reddit post content generators
│   ├── middleware/   # Request pipeline (error handling, logging)
│   ├── config/      # Server configuration
│   ├── logging/     # Structured logging
│   ├── metrics/     # Counter, gauge, timing tracking
│   ├── telemetry/   # Distributed tracing
│   ├── utils/       # Server-side helpers
│   └── types/       # Server-only TypeScript types
│
├── shared/          # Isomorphic code (used by both client & server)
│   ├── models/      # Domain models (Show, Episode, TrackedShow, etc.)
│   ├── dto/         # Data Transfer Objects for API communication
│   ├── enums/       # Constants (ShowStatus, PostStatus)
│   └── constants/   # Shared configuration values

docs/                # Project documentation
```

## Key Design Decisions

### Why Providers instead of direct API calls?

The app needs to support multiple episode data sources (TVMaze, TMDB, AniList, MyAnimeList). Each has different:
- API structure (REST vs GraphQL)
- Rate limiting
- Authentication
- Data formats

The `IEpisodeProvider` interface makes data sources swappable. Adding a new source means:
1. Create a new class implementing `IEpisodeProvider`
2. Register it in `ProviderRegistry`
3. Done — the scheduler never changes.

### Why Repositories?

Services should not know how data is stored. Repositories abstract the storage layer (Devvit's Redis-like KV store) behind clean CRUD interfaces. This makes testing easier and allows swapping storage strategies without touching business logic.

### Why an Event Bus?

Direct service-to-service calls create tight coupling. The event bus allows:
- **Observability**: Log every event for a complete audit trail
- **Metrics**: Count events by type, track timing
- **Notifications**: Webhook on post failures
- **Decoupling**: Post Scheduler doesn't need to know about the Logger

### Why Formatters?

Reddit post formatting is complex and visual. Keeping it in a dedicated layer prevents `RedditPostService` from becoming an 800-line file with markdown mixed into HTTP calls.

### Why State Machines?

A scheduled post goes through a lifecycle:
`pending → scheduled → posting → posted → archived`

Without explicit states, you get bugs:
- Posts posted twice
- Failed posts never retried
- No visibility into which step failed

The state machine ensures deterministic transitions and makes failure modes explicit.