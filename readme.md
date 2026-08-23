# Episode Scheduler

![Platform](https://img.shields.io/badge/platform-Devvit-FF4500?style=flat&logo=reddit&logoColor=white)
![Language](https://img.shields.io/badge/language-TypeScript-3178c6?style=flat&logo=typescript&logoColor=white)
![Build](https://img.shields.io/badge/build-esbuild-FFCF00?style=flat&logo=esbuild&logoColor=black)
![Runtime](https://img.shields.io/badge/runtime-Node.js-339933?style=flat&logo=node.js&logoColor=white)
![Storage](https://img.shields.io/badge/storage-Devvit%20KV-35c9e0?style=flat)



A **Devvit** app for Reddit that automatically schedules and posts episode discussion threads for TV shows, anime, donghua, and any serialized content. It pulls episode data from multiple sources, creates a **Discussion Hub** for every tracked show, and posts formatted discussion threads to your subreddit at the right time.

## How It Works

1. **Search** — find a show across TVMaze, AnimeSchedule, SIMKL, and AniList
2. **Track** — pick the season, set the lead time, choose a post flair, and optionally backfill already-aired episodes
3. **Schedule** — the app checks air times and auto-posts discussion threads at air time ± a signed offset (positive = before airing, negative = after airing, 0 = at air time)
4. **Manage** — view episode statuses, retry failed posts, and edit or delete threads from the show detail page

## Installing on a Subreddit

1. Add the app to your subreddit from the [Reddit Developer Portal](https://developers.reddit.com/apps/episodescheduler)
2. The app auto-creates a **welcome post** on install — open it to access the dashboard
3. You can also open the dashboard anytime via the subreddit menu: **"Open Episode Scheduler"**

### Dashboard

The dashboard is your command center. It shows a summary bar with counts for:

- **Upcoming** — episodes with a post scheduled to go live
- **Published** — successfully posted discussion threads
- **Failed** — posts that errored out (retry them from the show detail page)
- **Shows** — total number of shows you're tracking

Use the search bar to find shows, and click any tracked show to open its episode detail view.

![Dashboard](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerDashboard.PNG)

### Searching & Tracking Shows

Search results come from multiple providers:

| Provider | Content |
|----------|---------|
| TVMaze | Western TV shows |
| AnimeSchedule | Anime, donghua |
| SIMKL | Anime, donghua |
| AniList | Anime, donghua (adds external & streaming links) |

![Searching for shows](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerSearch.PNG)

When you find a show, click **+ Track**. The dialog lets you configure:

- **Season** — which season to track (franchise seasons are auto-detected, e.g. "Slay The Gods 2" → Season 2)
- **Lead Time** — how early before airing the post goes live (default: at air time)
- **Backfill already-aired episodes** — optionally create threads for episodes that already aired before tracking
- **Post flair** — applied to every episode thread and the Discussion Hub
- **Override schedule** — manually set the air date/time if the provider data is wrong

> The subreddit is read-only in this dialog — discussion threads are always posted to the subreddit the app is installed in.

![Track configuration](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeScheduleTrackConfig.png)

Once tracked, the show appears in your dashboard and the scheduler picks it up on the next tick.

### Show Detail & Episode Grid

Click a tracked show to see its episode grid. Each episode shows:

- **Episode number** and **title**
- **Air date and time**
- **Post status** — Pending, Scheduled, Posted, Aired (no post), Failed, or Archived
- A **⋮ menu** — View (open the thread), Edit (edit the post body), or Delete (remove the thread)

The page also shows the show's **Discussion Hub** card (view/edit/delete), and lets you **Edit Settings**, **Sync Now**, clear failed posts, or reset & re-sync the show.

![Show detail & episode grid](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerShowDetail.PNG)

### Episode Discussion Posts

Every episode gets a formatted discussion thread containing:

- **Season / episode heading** (uses the franchise season when configured)
- **Airdate** — shown in the show's broadcast timezone (e.g. `6:00 PM GMT+8`)
- **Network, Studios, Producers**
- **Writers / Directors** (TVMaze shows)
- **Runtime**
- **Watch links** — external & streaming links from AniList
- **Synopsis** — the episode summary, or the show's description as a fallback
- **Episode Discussion Hub** and **Previous Episode** links

The Discussion Hub is **stickied and locked** (no comments) and acts as the season's index — every episode thread links back to it, and it updates automatically as episodes air.

![Episode posts & Discussion Hub](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerPostsandHub.PNG)

### Countdowns

The **Countdowns** page shows the next episode for every tracked show, counting down to when the discussion **post goes live** (air time plus the signed post offset — positive posts before airing, negative after). Once a post is live, the countdown switches to the episode's air time.

![Countdowns](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerCountDowns.PNG)

### Templates

The **Templates** page lets you customize the post title template (`{title} | S{season}E{episode}{episodeTitle} | Episode Discussion`) and previews both the episode post body and the Discussion Hub body with live Markdown rendering.

**Available template variables:**

| Variable | Example |
|----------|---------|
| `{title}` | Swallowed Star 4th Season |
| `{season}` | 4 |
| `{episode}` | 153 |
| `{episodeTitle}` | Episode 153 |
| `{year}` | 2023 |
| `{network}` | Tencent Video |
| `{airdate}` | Monday, Aug 24, 2026 |
| `{airtime}` | 6:00 PM |
| `{heading}` | Episode 153 Discussion |
| `{studios}` | — |
| `{producers}` | — |
| `{writers}` | — |
| `{directors}` | — |
| `{runtime}` | — |
| `{watchLinks}` | — |
| `{synopsis}` | — |
| `{hubLink}` | — |
| `{previousLink}` | — |
| `{discussionPrompt}` | — |

### Settings

The **Settings** page lets you configure global defaults:

| Setting | Description |
|---------|-------------|
| **Automatic Scheduling** | Toggle auto-posting on/off globally (warns before disabling) |
| **Auto Sync Episode Data** | How often to refresh episode data from providers |
| **Default Time Zone** | Time zone for displaying air times in discussion posts |
| **Default Post Lead Time** | How early to create posts before air time |
| **Default Post Flair** | Flair template applied to all discussion posts |
| **Notifications** | Modmail alerts for failed posts, schedule changes, and provider outages |

Per-show settings (lead time, flair, season override) are configured when you track a show or via the show detail page.

![Settings](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerSettings.PNG)

### Logs

The **Logs** page provides a persistent log viewer backed by Redis. Unlike console logs that disappear on restart, these logs survive server restarts and are queryable from the UI.

**Features:**
- Filter by level (Info, Warning, Error, Debug)
- Filter by component (Scheduler, EpisodeWorker, SyncWorker, etc.)
- Auto-refresh every 10 seconds
- Clear logs button

**Use case:** If something breaks, open Logs → filter by **Error** → copy the entries → send them to the developer for debugging.

![Logs](https://raw.githubusercontent.com/mydonghualistapp-oss/EpisodeScheduler/main/screenshots/EpisodeSchedulerLogs.PNG)

## Data Sources

| Provider | Content | Cross-linking |
|----------|---------|---------------|
| [TVMaze](https://www.tvmaze.com/) | Western TV shows, writers/directors/runtime | — |
| [AnimeSchedule](https://animeschedule.net/) | Anime, donghua, airing schedule, weekly time slots | MAL/AniList IDs from `websites` |
| [SIMKL](https://simkl.com/) | Anime, donghua, synopses, studios, producers, full episode catalogs | — |
| [AniList](https://anilist.co/) | Anime, donghua, external & streaming links | AniList IDs for link enrichment |

### Cross-Provider Linking

When tracking an anime/donghua show, the app automatically links across providers to get the best data:

1. **SIMKL** provides the full episode catalog (150+ episodes for long-running donghua)
2. **AnimeSchedule** provides the weekly air time slot (e.g. "Mondays at 6:00 PM Asia/Shanghai")
3. **AniList** provides external links (streaming, social media)

The app extracts MAL/AniList IDs from AnimeSchedule's detail endpoint and caches them, enabling exact timetable matching instead of fuzzy title search.

## Support & Bug Reports

Found a bug or something not working as expected? Message [u/MyDonghuaList](https://www.reddit.com/user/MyDonghuaList) on Reddit.