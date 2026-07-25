# Episode Scheduler

A **Devvit** app for Reddit that automatically schedules and posts episode discussion threads for TV shows, anime, donghua, and any serialized content. Powered by multiple metadata providers with a configurable timetable system.

## Features

- **Multi-Provider Support** — Fetches episode data from:
  - [TVMaze](https://www.tvmaze.com/) — Western TV shows
  - [TMDB](https://www.themoviedb.org/) — Movies and TV series
  - [AniList](https://anilist.co/) — Anime, donghua, and Asian content
- **Scheduled Posting** — Automated episode discussion threads posted on Reddit based on a configurable timetable
- **Provider Registry** — Extensible provider system to add new data sources
- **Search Service** — Unified search across all providers
- **Reddit Integration** — Posts formatted with discussion prompts, episode details, and metadata
- **Event System** — EventBus with logging and metrics handlers for monitoring
- **TypeScript** — Full type safety across shared models, DTOs, and API contracts

## Prerequisites

- [Node.js 22+](https://nodejs.org/)
- A [Reddit](https://www.reddit.com/) account
- Registered app on [Reddit Developers](https://developers.reddit.com/)

## Getting Started

### 1. Install dependencies

```bash
npm install
```

### 2. Login to Reddit

```bash
devvit login
```

### 3. Start a playtest

```bash
npm run playtest
```

Or specify an existing subreddit:

```bash
npm run playtest r/your-test-subreddit
```

This will:
- Build the client and server bundles
- Upload assets to Reddit
- Create or update a test subreddit
- Start a live playtest session with hot reload

## Commands

| Command | Description |
|---------|-------------|
| `npm run dev` | Start development watch mode (client + server) |
| `npm run playtest [r/sub]` | Watch, build, upload, and install on Reddit |
| `npm run build` | Build client and server with esbuild |
| `npm run clean` | Remove build outputs |
| `npm run test` | Run TypeScript checks, linting, and unit tests |
| `npm run test:types` | TypeScript type checking only |
| `npm run test:unit` | Run unit tests with Node test runner |
| `npm run format` | Auto-fix lint and formatting issues |
| `npm run lint` | Check lint and formatting |
| `npm run publish` | Clean, build, upload, and submit for review |

## Project Structure

```
src/
├── client/          # WebView client components
│   ├── components/  # ShowSearch, ScheduleList, SettingsForm
│   ├── hooks/       # Custom hooks (useApiClient)
│   ├── services/    # API client
│   └── pages/       # Page components
├── server/          # Devvit server runtime
│   ├── api/         # REST API routes (shows, schedule, settings)
│   ├── config/      # Server configuration
│   ├── events/      # EventBus with Log and Metrics handlers
│   ├── formatters/  # Discussion, Title, Markdown formatters
│   ├── jobs/        # Scheduler job for automated posting
│   ├── logging/     # Logging infrastructure
│   ├── metrics/     # Metrics collection
│   ├── middleware/   # Error handler, request logger
│   ├── providers/   # TVMaze, TMDB, AniList + ProviderRegistry
│   ├── repositories/ # Data access layer (Show, Episode, Post, Settings)
│   ├── routes/      # Route definitions
│   ├── services/    # Business logic (Show, Episode, Schedule, etc.)
│   ├── telemetry/   # Telemetry infrastructure
│   ├── types/       # Server-specific types
│   ├── utils/       # Date utilities
│   └── workers/     # Episode, Sync, Cleanup workers
└── shared/          # Shared between client and server
    ├── constants/   # App constants
    ├── dto/         # Data transfer objects (Show, Episode, Schedule)
    ├── enums/       # ShowStatus, PostStatus
    └── models/      # Episode, Show, TrackedShow, AppSettings, ScheduledPost
```

## Architecture

The app uses an event-driven architecture:

1. **Providers** fetch episode data from external APIs
2. **Services** process and transform the data
3. **Scheduler** determines when to post based on the timetable
4. **Workers** execute scheduled tasks
5. **Formatters** create Reddit-ready post content
6. **API routes** expose functionality to the WebView client
7. **EventBus** publishes events for logging and metrics

See [`docs/architecture.md`](docs/architecture.md) for detailed architecture documentation.

## API Documentation

API endpoints and usage documentation can be found in [`docs/api.md`](docs/api.md).

## License

This project is licensed under the BSD 3-Clause License — see the [LICENSE](LICENSE) file for details.