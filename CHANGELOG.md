# Changelog

All notable changes to **Episode Scheduler** (a Devvit app for scheduling
episode discussion threads on Reddit) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.0.13] - 2026-08-22

This release fixes critical persistence and scheduling bugs, adds
cross-provider ID linking, and hardens the episode discovery pipeline.

### Fixed

- **Settings POST route broken** — the router used `EndpointMethod[endpoint]`
  (a static declared-method map) instead of the actual HTTP method from
  `reqMsg.method`. Since `EndpointMethod[Endpoint.Settings]` was `'GET'`,
  every POST to save templates/settings was silently routed to the GET
  handler, so nothing was ever persisted. The title template appeared to
  survive page reloads only because its default value matched what the
  user typed.
- **Duplicate Reddit hub creation** — a race condition between the track
  handler and the scheduler tick allowed two concurrent calls to
  `discoverNewEpisodesForShow` to both pass the throttle check and create
  duplicate episode discussion hubs. Fixed with a per-show in-memory lock
  and early throttle recording.
- **Wrong timetable match for donghua** — Chinese-only names (e.g.
  `\u541e\u566c\u661f\u7a7a`) normalized to empty strings after stripping
  non-ASCII characters, and `target.includes('')` is always `true` in
  JavaScript, causing every Chinese show to match the first timetable
  entry. Added `.filter(c => c.length > 2)` to skip empty/short strings.
- **Timezone wrong for Chinese donghua** — the fuzzy title match was
  hitting the wrong timetable entry (`donghua=false` → `Asia/Tokyo`
  instead of `Asia/Shanghai`). Now uses MAL ID–based route lookup for
  exact matching, with AnimeSchedule's `donghua` flag for correct
  timezone.
- **SIMKL episode catalog missing** — AnimeSchedule's `getEpisodes()` only
  returned the current timetable entry (1 episode). Added fallback to
  SIMKL's full episode catalog when the source provider returns ≤1
  episode.
- **`weeklyAirSlot` lost after restart** — `EpisodeWorker` now loads the
  stored show record from storage and carries forward `weeklyAirSlot` if
  the in-memory show doesn't have it, eliminating the null window after
  server restarts.
- **Audit log crash** — Devvit's Redis client doesn't expose list
  operations (`rPush`, `lRange`, `lTrim`). Rewrote `AuditLog` to use
  Redis hash operations instead.
- **`airDateTimeUtc=n/a`** — `AnimeScheduleProvider.getEpisodes()` now
  sets `airDateTimeUtc` from the timetable entry's episode date, so
  countdown endpoints don't need manual timezone conversion.
- **MAL route lookup 500 error** — `lookupMalRoute` called
  `searchShows()` which hit a broken AnimeSchedule `/anime?q=` endpoint.
  Replaced with timetable-based lookup using `findInTimetable`.
- **Season number filter mismatch** — when no episodes match the tracked
  season (e.g. SIMKL returns `seasonNumber: 2` but `tracked.season: 1`),
  the code now falls back to all episodes instead of returning an empty
  list. Applied in `shows.ts`, `EpisodeWorker.ts`, and `ScheduleService.ts`.
- **Countdown shows wrong season** — countdown and dashboard endpoints
  now use `tracked.titleSeason ?? next.seasonNumber` so the display
  respects the user's franchise season override.

### Added

- **`malId` and `anilistId` on Show model** — cross-provider numeric IDs
  extracted from AnimeSchedule's `/anime/{slug}` detail endpoint
  (`websites.mal`, `websites.aniList`).
- **MAL → AnimeSchedule route cache** — maps MAL ID to timetable route
  slug for exact matching instead of fuzzy title search. Populated on
  first track via `lookupMalRoute`.
- **`lookupMalRoute(showTitle)`** — resolves a show title to its
  AnimeSchedule route by searching the timetable (fuzzy match), then
  fetching `/anime/{route}` for the MAL ID. Caches the mapping for
  subsequent lookups.
- **Per-show discovery lock** — `EpisodeWorker.discoveryLocks` Map
  ensures only one `discoverNewEpisodesForShow` runs per tracked show at
  a time, preventing duplicate posts and hubs from concurrent callers.

### Changed

- `findInTimetable()` now accepts a `malId` parameter and tries the
  MAL → route cache before falling back to fuzzy title match.
- `refreshWeeklyAirSlotIfNeeded()` calls `lookupMalRoute()` on first
  track to populate the MAL cache before timetable lookup.
- `mapAnimeToShow()` now extracts `malId` and `anilistId` from the
  AnimeSchedule `websites` URLs.
- `AnimeScheduleAnime` interface extended with `websites` field (MAL,
  AniList, Kitsu, AniDB URLs).

## [0.0.12] - 2026-08-21

This release focuses on moderation tooling, reliability, and abuse
protection: per-season configuration, show completion tracking, bulk
operations, data portability, audit logging, webhooks, and rate limiting.

### Added

- **Per-season tracking configuration** — each tracked season can now override
  post lead time, title template, franchise title season, flair, backfill,
  spoiler synopsis, and active/complete state, falling back to show-level
  defaults (`trackedSeasons` on `TrackedShow`, `shared/utils/seasonSettings.ts`).
- **"Mark as Complete" toggle** for tracked shows — pauses episode discovery
  for ended shows to conserve provider API quota; shows a completion banner on
  the dashboard and excludes the show from public countdowns
  (`POST /api/v1/shows/set-complete`).
- **Signed post offsets** — lead time now accepts negative values to post
  *after* airing (e.g. `-180` = 3 hours after) and `0` for exactly at air
  time, in addition to the existing post-before-airing behavior. No migration
  needed; existing positive values are unchanged.
- **Customizable post body templates** — new global `defaultBodyTemplate`
  setting plus a per-show `bodyTemplateOverride`, with a template variable
  reference and live preview in the track config dialog.
- **"Post Now" action** — immediately publish a pending, scheduled, retrying,
  or failed episode thread from the episode grid or the actions sheet
  (`POST /api/v1/schedule/post-now`).
- **"Clear All Failed" action** — delete all failed/retrying posts globally,
  including orphaned posts from untracked shows
  (`POST /api/v1/schedule/clear-all-failed`); surfaced as a button next to the
  Failed count on the dashboard summary.
- **Data export/import** — full JSON backup and restore of settings, tracked
  shows, episodes, and scheduled posts for migrating between subreddits or
  disaster recovery (`GET /api/v1/shows/export`, `POST /api/v1/shows/import`).
- **Bulk operations** — bulk untrack, bulk sync, and bulk post deletion with
  bounded concurrency so large batches don't overwhelm the Reddit API or
  external providers.
- **Moderator audit log** — append-only, Redis-backed record of moderator
  actions (track/untrack/delete, settings changes, post actions, import/export,
  etc.) with a 1,000-entry retention window for accountability and debugging.
- **Webhook notifications** — Discord-compatible embed notifications for post
  failures/successes, shows tracked/untracked/completed, sync completion, and
  Reddit outages (configurable per event type).
- **Reddit API health monitor** — tracks consecutive Reddit API failures
  (marked unhealthy after 3) and surfaces the status on the dashboard so
  moderators can tell their own config issues apart from Reddit-wide outages.
- **API rate limiting** — in-memory sliding-window limiter on expensive
  endpoints: search (20/min), track (10/min), sync-all (5 per 5 min); returns
  HTTP 429 with a retry-after message when exceeded.
- **Show metadata cache** — shared in-memory TTL cache (5 min default) used by
  the scheduler services to eliminate duplicate provider API calls for the
  same show within a single tick.
- **HTML entity decoding** — show/episode titles from providers (e.g. AniList's
  `&#039;`) are decoded to plain Unicode before posting, since Reddit's API
  does not decode entities.
- **Cached weekly air slot** (`weeklyAirSlot`) — a show's recurring broadcast
  weekday/time/timezone, derived once from AnimeSchedule's timetable and
  applied to every episode instead of being re-fetched per episode or tick.
- **Timezone-correct episode previews** — upcoming episode previews now carry
  the precise UTC air instant, the show's IANA broadcast timezone, and the air
  time source (AnimeSchedule, SIMKL, TVMaze) through to the dashboard and
  track config dialog.
- **Request correlation IDs** and shared HTTP helpers for log tracing.
- **Unit tests** for air-time enrichment.
- **iOS splash hardening** — dynamic viewport height (`dvh` with `vh`
  fallback) and 16px input font to prevent the webview auto-zooming into
  inputs on focus.

### Fixed

- **Countdown honesty** — the public countdown now cross-references the actual
  post record for each episode: only a `posted` status renders as "live", and
  the real scheduled time from the stored post is displayed even when the
  offset was recently changed. Completed shows no longer appear in countdowns.
- **Dev cleanup endpoint** is now restricted to the designated test subreddit
  (HTTP 403 elsewhere) instead of being reachable from any installation.

### Improved

- Reworked the air-time enrichment pipeline and the sync, episode, and cleanup
  workers around the cached weekly air slot and per-season settings model.
- Episode actions sheet gained a subtitle row; the dashboard episode grid now
  shows the scheduled post time per episode.
- Post repository gained a latest-post-per-episode index used by countdowns
  and the dashboard.
- Track config dialog reorganized around the new per-season and template
  options.

### Security

- **Image proxy SSRF hardening** — the proxy now validates against a hostname
  allowlist (`static.tvmaze.com`, `img.animeschedule.net`, `simkl.in`, …)
  instead of prefix-matching the full URL, blocking bypasses such as
  `https://static.tvmaze.com.evil.com/`.
- **Rate limiting** on search, track, and sync-all endpoints (see Added)
  protects against request flooding.
- **1 MB request-body cap** on JSON parsing prevents oversized-payload
  out-of-memory crashes.

### Performance

- Metadata cache removes redundant provider API calls within scheduler ticks.
- Completed shows are skipped during discovery syncs and countdown queries,
  conserving provider rate-limit quota.
- Bulk operations run with bounded concurrency (max 3 in flight) to stay
  within Reddit and provider rate limits.

## [0.0.11] - 2026-08-19

_The latest version approved by Reddit — committed before this changelog was
introduced. Notable highlights from the commit history are summarized below._

### Added

- Core episode scheduler: track shows from TVMaze, SIMKL, AnimeSchedule, and
  AniList; automatically create episode discussion threads on a schedule, with
  duplicate guards, hub links, and synopsis fallback to the show description.
- AniList provider with external/streaming links.
- Franchise-season override for post titles with automatic season detection.
- Per-show post flair, hub-only auto-lock, countdown lead time, and TVMaze
  network credits.
- Notifications, settings load/save, show deletion, and a hub menu.
- Public countdown view for non-moderators on the dashboard post, plus a
  dedicated welcome + countdown landing page for non-mods.
- Spoiler synopsis toggle and a hub summary column.
- Native Devvit cron scheduler with discovery throttling.
- Bottom-sheet episode actions UI replacing the floating popover menu.
- Comprehensive IANA timezone selector with search.
- README rewritten with screenshots and a usage guide; terms and privacy docs
  updated for the current providers.

### Fixed

- All `/api` endpoints gated behind a moderator check; subreddit menu action
  restricted to moderators.
- Landing page presentation and layout centering on the desktop webview;
  compact countdown card so the non-mod landing fits without a scrollbar.
- Mod-dependent UI held until the session resolves, eliminating label flash.
- Correct donghua air times derived from the AnimeSchedule slot.
- Redis `WRONGTYPE` settings error and TVMaze 404 log noise.
- Episode posts always fall back to the show description when no episode
  synopsis is available.
- Mobile: timezone search input hidden on small devices; `Africa/Kampala`
  added for WebView compatibility.

### Improved

- Upgraded to Devvit 0.14.0.
- Removed dead template code and unused components; resolved all TypeScript
  and lint errors.
