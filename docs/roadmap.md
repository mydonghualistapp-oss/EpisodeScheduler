# Roadmap

## MVP — Validate Core Workflow

The first release answers one question:

> Can a moderator install the app, search for a show, save it, and see it in a tracked list?

### Sprint 1: Show Search & Tracking (MVP)

```
Search Page → Search TVMaze → Display Results → Select Show → Save Show → Tracked Shows List
```

**Goal**: A moderator can install the app, search for a show by name, select it, and see it in a tracked list.

**Deliverables**:
- [ ] TVMazeProvider.searchShows() implementation
- [ ] Search UI component with query input
- [ ] Search results display with show details
- [ ] Show selection and save to repository
- [ ] Tracked shows list display
- [ ] Remove show from tracking

---

### Sprint 2: Episode Sync & Schedule

```
Sync Episodes → Store Episodes → View Upcoming Episodes
```

**Goal**: Episodes are synced from TVMaze and displayed in an upcoming schedule.

**Deliverables**:
- [ ] TVMazeProvider.getEpisodes() implementation
- [ ] Episode sync on track save
- [ ] EpisodeRepository storage
- [ ] Upcoming episode view

---

### Sprint 3: Automatic Posting

```
Scheduler → Find Due Episodes → Create Reddit Thread
```

**Goal**: The app automatically creates episode discussion threads on Reddit.

**Deliverables**:
- [ ] ScheduledPost state machine
- [ ] PostRepository due post queries
- [ ] ScheduleService.processScheduleTick()
- [ ] Execute due posts
- [ ] TitleFormatter and DiscussionFormatter basic implementation
- [ ] RedditPostService.createDiscussionPost()

---

### Sprint 4: Quality of Life

```
Flair Support → Sticky Posts → Retry Logic
```

**Goal**: Posts look good, are discoverable, and failures are handled gracefully.

**Deliverables**:
- [ ] Post flair assignment
- [ ] Sticky comment on new posts
- [ ] Error handling and retry logic
- [ ] Event-driven logging and metrics

---

## v1.0 — Production Ready

### Sprint 5: Multi-Provider

- [ ] ProviderRegistry failover
- [ ] TMDBProvider implementation
- [ ] Provider selection UI
- [ ] TVMaze + TMDB combined search

### Sprint 6: Moderator Dashboard

- [ ] Dashboard page with stats
- [ ] Schedule overview
- [ ] Failed post management
- [ ] Manual retry and cancel

### Sprint 7: Analytics

- [ ] Event-driven metrics
- [ ] Post success rate tracking
- [ ] Show popularity tracking
- [ ] Export to CSV

### Sprint 8: Import/Export

- [ ] Bulk import shows from list
- [ ] Export tracked shows
- [ ] Export schedule

---

## Future

- [ ] Discord webhook notifications on post failure
- [ ] AniList provider for anime
- [ ] MyAnimeList provider
- [ ] Custom post templates per show
- [ ] Multi-subreddit support
- [ ] Auto-flair detection
- [ ] Scheduled post preview
- [ ] Post history and search
- [ ] Web UI for configuration

---

## Version History

| Version | Date | Features |
|---|---|---|
| v0.1 | TBD | Show search & tracking |
| v0.2 | TBD | Episode sync & schedule |
| v0.3 | TBD | Automatic posting |
| v0.4 | TBD | Flairs, sticky posts, retries |
| v1.0 | TBD | Multi-provider, dashboard, analytics |