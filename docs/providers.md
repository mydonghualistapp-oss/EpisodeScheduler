# Providers

## Overview

Providers are data source adapters that implement the `IEpisodeProvider` interface. They abstract external APIs behind a common contract, letting the scheduler fetch episode data without caring which provider is being used.

## Interface

```ts
interface IEpisodeProvider {
  readonly name: string
  searchShows(query: string): Promise<ProviderSearchResult[]>
  getShow(externalId: string): Promise<Show | null>
  getEpisodes(showExternalId: string): Promise<Episode[]>
  getSchedule(date: string): Promise<Episode[]>
  isAvailable(): Promise<boolean>
}
```

## Built-in Providers

### TVMazeProvider

- **API**: REST (https://api.tvmaze.com)
- **Data**: TV shows, web series
- **Auth**: None (free tier with rate limiting)
- **Pros**: Rich schedule endpoint, episode data by date
- **Status**: TODO

### TMDBProvider

- **API**: REST (https://api.themoviedb.org/3)
- **Data**: TV shows, movies
- **Auth**: API key required
- **Pros**: Large catalog, high-quality images
- **Cons**: No single schedule endpoint (must iterate seasons)
- **Status**: TODO

### AniListProvider

- **API**: GraphQL (https://graphql.anilist.co)
- **Data**: Anime, donghua
- **Auth**: Optional Bearer token (public API works without one)
- **Pros**: Excellent search + metadata (synopsis, studios, producers) and
  external/streaming links (official site, Weibo, Tencent Video, WeTV…);
  exposes the next airing episode via `nextAiringEpisode`
- **Cons**: No per-episode back-catalog — `getEpisodes()` returns only the
  next airing episode
- **Status**: Implemented

## Adding a New Provider

1. Create a folder under `src/server/providers/<name>/`
2. Create a class that implements `IEpisodeProvider`
3. Register it in `ProviderRegistry`

```ts
import { ProviderRegistry } from './ProviderRegistry.ts'
import { MyNewProvider } from './mynewprovider/MyNewProvider.ts'

const registry = new ProviderRegistry()
registry.register(new MyNewProvider())
```

## Provider Registry

The `ProviderRegistry` manages all registered providers:

- **Registration**: `register(provider)` — adds a provider
- **Search**: `searchAll(query)` — fans out search to all providers, deduplicates by normalized title
- **Failover**: If the primary provider is unavailable, the registry attempts the next one
- **Priority**: Providers can be ordered by priority for search result weighting

## Testing Provider Health

Each provider implements `isAvailable()`. The registry periodically checks availability and emits `provider:unavailable` events when a provider goes down.