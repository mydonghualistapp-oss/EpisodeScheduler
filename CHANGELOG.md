# Changelog

All notable changes to **Episode Scheduler** (a Devvit app for scheduling
episode discussion threads on Reddit) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.0.73] - 2026-10-19

This release makes episode-thread images survive the edit flow: edited posts
keep their artwork and moderator-added pictures, and the black "image was
probably deleted" placeholder can no longer appear below them.

### Added

- **Edit Discussion Post dialog** — moderators can edit a thread's body from
  the episode grid (⋮ → Edit). Reddit markdown round-trips exactly as typed,
  and an optional picture (file picker or image URL) is uploaded to Reddit's
  CDN and embedded below the episode artwork. Published post titles are
  read-only — Reddit does not allow renaming an already-published post, so a
  requested title change is rejected up front instead of half-applying.

### Fixed

- **Post images no longer break or duplicate on edit** — the edit flow now
  recovers every image the live post carries from Reddit's serializations
  (captioned CDN-URL lines, bare `preview.redd.it` lines, and Devvit's
  `![img](<mediaId> "caption")` form) and re-registers each one with a byte
  round-trip: the image is downloaded (`i.redd.it/<mediaId>.<ext>`) and
  re-uploaded as fresh media. Reddit never re-registers a URL its own
  serialization produced — such attempts created `*Processing img …*` entries
  that rendered as the black "image was probably deleted" box below the two
  real pictures (the "black image below the pictures" reports).
- **No duplicate "Episode Artwork" on save** — a media-id artwork line counts
  as the artwork during recovery, so the missing-artwork fallback no longer
  embeds a second copy of it above/below the real one.
- **Dead media is dropped instead of embedded** — an image whose bytes cannot
  be fetched (a media entry that never finished processing) is removed from
  the submitted document, so a broken edit heals the post rather than adding
  another placeholder.
- **Fresh uploads embed as-is** — a picture uploaded in the same request is
  marked fresh and embedded directly, without a redundant re-upload.

## [0.0.71] - 2026-10-11

This release fixes episode threads never being pinned to Community Highlights,
makes hub pinning optional, and hands flair choices fully back to moderators.

### Removed

- **Dedicated "Megathread" and "Event" flairs** — the app no longer creates
  these flair templates on install, no longer applies them to Discussion Hubs
  and live episode threads, and their settings are gone from the Settings page.
  Every post now uses the flair moderators choose (the per-show flair, falling
  back to the subreddit default). Posts that already carry the old Event flair
  still get it reverted to the regular flair when the episode window ends.

### Fixed

- **SIMKL "Data source" line removed** — episode threads and Discussion Hubs
  no longer print the `*[Data source](https://simkl.com/tv/…)*` attribution
  line. Hubs drop it on their next sync; already-posted episode threads keep
  the old body until recreated.
- **Hub intro no longer renders as oversized heading text** — the hub body
  builder dropped its blank lines (`.filter(Boolean)`), so markdown read the
  intro paragraph directly followed by `---` as a setext heading (rendered
  large/bold by Reddit); the footer lines also merged into the last legend
  bullet. Blank lines between blocks are preserved now, and the data-source
  line gets its own paragraph.
- **Episode threads are now pinned to the first highlight slot** — the sticky
  lifecycle documented since v0.0.18 was never wired up: the scheduler only
  ever pinned the Discussion Hub, so new episode threads (e.g. episode 6) never
  reached Community Highlights. Live/upcoming threads are now pinned to slot 1
  (the top spot), replacing the previous episode's pin.
- **Unpinning was broken** — `unstickyPost` called `Post.sticky(false)`, which
  sends `{state: true}` and re-pinned the post instead of removing it. It now
  calls `Post.unsticky()`. `setStickyPost` passes a real highlight slot (1-4)
  instead of a boolean.
- **Episode artwork** — discussion threads now embed the episode still (or the
  show poster as a fallback): the artwork is uploaded to Reddit's CDN and passed
  to the RichText builder. The create call previously omitted the artwork
  argument entirely, so posts rendered without an image.

### Added

- **Spoiler option** — new *Mark posts as spoiler* toggle in Settings: every
  app-created post (episode threads and Discussion Hubs) is submitted as a
  spoiler. Off by default.
- **Installed-version badge** — the sidebar footer shows the app version
  running in the community (e.g. "v0.0.71 · r/kdramas"), read from the Devvit
  request context, so moderators can tell whether their community is behind the
  latest release. Hidden when the platform reports no version (local dev).
- **Post-airing unpin lifecycle** — once an episode's runtime (plus a 15-minute
  buffer) elapses, its thread is unpinned, so only currently-live episodes stay
  pinned. Backfill (already-aired) episodes are never pinned.
- **Community Highlights settings** — two new toggles on the General Settings
  page: *Pin new episode threads* (`autoStickyPosts`, default on) and *Pin the
  Discussion Hub* (`autoStickyHub`, default on). Turning hub pinning off
  releases an existing hub pin, so moderators can keep their own pinned posts.
- **Per-show sticky overrides** — each show's *Edit Settings* dialog now lets
  moderators choose the Community Highlight slot (1-4) live episode threads are
  pinned to and the pin duration in minutes after air time (blank = runtime +
  15 min; `0` = never pin that show).
- **Installed-version report** — `npm run check:installs` lists every
  community's installed app version after a publish and flags outdated ones,
  since Reddit does not update installed communities automatically. Communities
  where another mod installed the app live in
  `scripts/installed-communities.json`; installs made from this account are
  discovered automatically.

### Changed

- **Discussion Hub links the episode title** — in the hub table the episode
  title itself is now the link to its thread (`[Episode Title](url)`), and the
  Discussion column shows just a ✅. The previous format hid the link behind a
  small "Thread" label in the far-right column, which mobile readers kept
  missing. Rows without a live thread keep their plain title and status
  (🕐 Scheduled/Pending, ⚠️ Delayed, ⏳ Not covered).
- **Community Highlights now use Reddit's native highlight API** — pinning is
  done with `post.highlight()` and `subreddit.reorderHighlightedPosts()` (new
  in devvit 0.14.7) instead of the legacy `post.sticky(slot)` call, so a newly
  pinned episode thread reliably lands in the requested slot — slot 1 by
  default — instead of just being appended to the highlights. Episode pins also
  carry an expiry Reddit enforces itself; the scheduler's lifecycle pass
  remains the authoritative cleanup.
- **Devvit SDK 0.14.7** — `devvit` and all `@devvit/*` packages updated from
  0.14.1; no breaking changes in that range. Notable additions: a Community
  Highlights API in 0.14.7 (`post.highlight()` / `post.unhighlight()`) and
  app-created cron jobs surviving deployments in 0.14.6.

## [0.0.70] - 2026-08-31

This release adds episode override support from AnimeSchedule, fixes the
tracked-button identity crisis, shows broadcast timezone in episode grids,
and disables auto-clean in favor of manual post management.

### Changed

- **Completed-show calendar TTL** — completed shows now get a 7-day calendar
  cache TTL instead of 6 hours. Once a show is marked complete, its calendar
  won't be refreshed for a full week, since there are no new episodes to
  discover.
- **Auto-complete when all tracked-season episodes have aired** — the app now
  auto-marks a show as complete when every episode in the tracked season has
  aired, regardless of what TVMaze says about the show status. This fixes the
  case where TVMaze reports "Running" but the tracked season is already done
  (e.g. a show that hasn't been renewed but still shows as running). When all
  episodes air, the show gets a completion banner, gets excluded from public
  countdowns, and stops hitting providers for calendar refreshes.
- **`isComplete` now used everywhere** — `SyncWorker` skips completed shows
  entirely, `EpisodeWorker` skips discovery for completed shows, SIMKL
  enrichment skips completed shows, and the calendar resolver gives completed
  shows a 7-day TTL. All paths were already present but weren't being triggered
  because `isComplete` was never set automatically.
- **Per-show enrichment cooldown** — show enrichment (SIMKL TV matching,
  AnimeSchedule weekly air-slot refresh, and AniList link enrichment) is now
  guarded by a per-show cooldown: 6 hours for active shows and 24 hours for
  completed shows. The cooldown is only set on a *successful* enrichment, so a
  failed or rate-limited attempt never blocks a later retry. A normal scheduler
  tick can no longer trigger provider enrichment on every cycle when the
  underlying data hasn't changed.
- **In-flight enrichment deduplication** — concurrent enrichment requests for
  the same show (e.g. hub sync and a sync tick arriving together) now share a
  single in-flight operation instead of firing independent provider requests;
  callers wait on the same promise and reuse its result. Manual/force refresh
  bypasses both the cooldown and the dedup. The guard is an additional safety
  net layered beneath the existing CalendarResolver cache and fingerprint
  logic, and SIMKL requests still pass through the existing global SIMKL rate
  limiter, so a 429 backs off exactly as before.

### Added

- **Episode override support from AnimeSchedule** — the app now fetches
  `episodeOverride` and `subtractedEpisodeNumber` from AnimeSchedule's API.
  When a batch drop occurs (e.g. episodes 7–12 on the same date), the
  scheduler expands them into individual episode records so each gets its
  own discussion thread. Override data is persisted on the Show record
  (`episodeOverride` field) and logged when detected.
- **Posts page** — a new sidebar section listing all bot-created Reddit
  posts grouped by subreddit, then by show. Each post is shown as a
  horizontal card with title, status badge (Tracked/Hub/Orphaned),
  relative time, upvote/comment counts, and a ⋮ menu with View Post
  and Delete options. Posts are discovered via both Reddit search (for
  accessible posts) and direct storage-based fetch (for mod-removed
  posts that Reddit search won't return).
- **Bot author filtering on Posts page** — the Posts endpoint now
  hardcodes the bot username (`episodescheduler`) to only show posts
  authored by the app itself, not by other users.
- **Broadcast timezone in episode grid** — the show detail episode grid
  now shows air times in the show's broadcast timezone (e.g. `12:00 PM
  EDT` for HBO, `6:00 PM GMT+8` for donghua) instead of raw 24h time
  or local time.
- **TVDB animation/donghua filter** — TVDB search now filters out
  animation shows airing on Chinese/Japanese/Korean networks, preventing
  donghua from appearing as TVDB-sourced results when TVMaze correctly
  blocks them (the TVDB fallback was bypassing TVMaze's type filter).

### Fixed

- **"Tracked" button always showing "+ Track"** — `DashboardPage` and
  `SearchPage` were passing tracked record IDs (`ts:subreddit:simkl-123`)
  to `ShowSearch.setTrackedIds()` instead of provider show IDs
  (`simkl-123`). Since `ShowSearch` compared against `entry.show.id`
  (the provider ID), they never matched. Fixed both files to use
  `showId`. Additionally added title-based fallback matching so shows
  tracked via one provider are recognized even when search returns
  results from a different provider.
- **SearchPage `show.source` type error** — `TrackedShowItem` doesn't
  have a `source` property; the mapping was using it incorrectly.
- **Missing imports after page split** — the file split from the monolithic
  `index.ts` into separate page files dropped several shared imports:
  `generateTimezoneOptions`, `showAppToast`, `confirmDialog`, `ApiClient`,
  `TEST_SUBREDDIT`, `renderRedditMarkdown`, `navigateToUrl`,
  `TimezoneSelectorUtils`. All restored.
- **Wrong import path in ShowDetailPage** — `../../../shared/api.ts`
  corrected to `../../shared/api.ts` after the page files moved into
  `src/client/pages/`.

### Changed

- **Auto-clean disabled** — the automatic Reddit duplicate cleanup
  (`autoCleanRedditDuplicates`) is now commented out in the scheduler
  tick. Duplication guards on new posts remain active, but existing
  duplicates are left for moderators to manage manually via the Posts
  page. This prevents the auto-clean from accidentally removing
  legitimate posts.

## [0.0.18] - 2026-08-27

This release adds episode artwork in discussion posts, RichText formatting,
a sticky/flair lifecycle for live episodes, automatic flair creation,
duplicate post detection and cleanup, and several UX improvements.

### Added

- **Episode artwork in discussion posts** — each episode thread now includes
  the episode's still image rendered via Reddit RichText (uploaded to Reddit
  CDN via `i.redd.it`). Falls back to show poster → TVDB when episode art is
  missing. Re-fetches from TVmaze on-the-fly if artwork appears after initial
  sync.
- **RichText post formatting** — markdown post bodies are converted to native
  Reddit RichText with proper bold (`**...**`), headings (`#`), spoiler bars
  (`>!...!<`), clickable links (`[text](url)`), horizontal rules (`---`), and
  blockquotes. Links render as actual clickable rich-text links instead of raw
  markdown.
- **Sticky post lifecycle** — upcoming episode posts are automatically stickied
  to Community Highlights when created. After the episode's runtime expires
  (+15 min buffer for schedule variance), the post is unstickied so only
  currently-airing episodes stay in highlights.
- **"Event" flair for live episodes** — upcoming episode posts receive an
  "Event" flair when created. After the episode duration expires, the flair
  switches to the show's regular post flair (or is removed if none configured).
  Backfill (past) episodes are never sticky and use the regular flair from the
  start.
- **"Megathread" flair for Discussion Hubs** — hub posts now use a dedicated
  "Megathread" flair template instead of the show's regular flair.
- **Auto-create flair templates** — the app automatically creates
  "Megathread" (blue `#0079D3`) and "Event" (orange `#FF4500`) flair
  templates on app install and on the first scheduler tick. If flairs with
  those names already exist, they are reused.
- **New settings** — `megathreadFlairTemplateId` and `eventFlairTemplateId`
  for configuring the flair templates used by the sticky lifecycle.
- **Duplicate episode detection** — episodes with multiple posted records
  display a red "N× Duplicate" badge. Click the badge to clean up: keeps
  the most recent post and deletes extras from Reddit.
- **Hub duplicate cleanup** — 🧹 button on the Discussion Hub panel searches
  for orphaned hub posts (stickied "Episode Discussion Hub" posts not linked
  to any tracked show) and deletes them.
- **Search page tracked shows** — the search page now loads existing tracked
  shows from the API on mount, showing "Loading…" instead of "No shows
  tracked yet" while fetching.
- **`originalImageUrl`** on Episode and Show models — stores the
  full-resolution TVmaze image URL (separate from the `medium` thumbnail used
  in the UI) for higher-quality post artwork.

### Fixed

- **Artwork not rendering** — Reddit's new Reddit doesn't render markdown
  `![alt](url)` images in self-posts. Switched to Reddit's RichText API
  (`RichTextBuilder` with `p.image()`) for proper image embedding.
- **Dashboard flash of "no shows"** — dashboard now shows a loading state
  instead of briefly displaying "No shows tracked yet" before data loads.
- **Bold wrappers around links** — `**[text](url)**` no longer produces
  orphaned asterisks; the converter now detects bold-wrapped links and
  emits them as bold clickable links.
- **Link rendering** — markdown `[text](url)` links in post bodies now
  render as actual clickable rich-text links via `ctx.link()`.
- **Type errors** — fixed `show.source` null safety, stray `)` in
  ScheduleService, `TrackedShowItem` mapping in SearchPage, and test
  strictness for array indexing.

### Changed

- **TVMaze image preference** — `imageUrl` uses `medium` (~640px) for UI;
  `originalImageUrl` uses `original` (~800-1200px) only for post artwork.
- Hub posts now get "Megathread" flair priority over show/subreddit flair.
- Episode post creation differentiates backfill (no sticky, regular flair)
  from upcoming (sticky + Event flair).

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
  `吞噬星空`) normalized to empty strings after stripping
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
