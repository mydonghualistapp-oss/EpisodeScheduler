# Episode Scheduler

A **Devvit** app for Reddit that automatically schedules and posts episode discussion threads for TV shows, anime, donghua, and any serialized content. It pulls episode data from multiple sources and creates formatted discussion posts on your subreddit at the right time.

## How It Works

1. **Search** for a show across TVMaze and AnimeSchedule
2. **Track** it — pick the season, configure lead time, sticky, contest mode, and auto-lock
3. **Schedule** — the app checks air times and auto-posts discussion threads
4. **Manage** — view episode statuses, retry failed posts, edit or delete threads from the dashboard

## Installing on a Subreddit

1. Add the app to your subreddit from the [Reddit Developer Portal](https://developers.reddit.com/)
2. The app will auto-create a welcome post on install — open it to access the dashboard
3. You can also create additional posts via the subreddit menu: **"[episodescheduler] New Post"**

## Using the App

### Dashboard

The dashboard is your command center. It shows a summary bar with counts for:

- **Upcoming** — episodes scheduled to be posted
- **Published** — successfully posted discussion threads
- **Failed** — posts that errored out (retry them from the episode grid)
- **Shows** — total number of shows you're tracking

Below the summary you'll see your **Tracked Shows** list. Click any show to jump to its episode detail view.

### Searching & Tracking Shows

Use the search bar at the top of the dashboard to find shows. Results come from multiple providers:

| Provider | Content | Search by |
|----------|---------|-----------|
| TVMaze | Western TV shows | Name, network, year |
| AnimeSchedule | Anime, donghua | Title |

When you find a show you want, click the **+ Track** button. A dialog lets you configure:

- **Season** — which season to track
- **Lead Time** — how many minutes before airing to create the post (default: 30 min)
- **Sticky Post** — pin the discussion thread as a subreddit announcement
- **Contest Mode** — randomize comment sorting for the first few hours
- **Auto-Lock** — automatically lock the thread after X days

Once tracked, the show appears in your dashboard and the scheduler will pick it up on the next tick.

### Episode Grid

Click a tracked show to see its episode grid. Each episode shows:

- **Episode number** and **title**
- **Air date and time**
- **Post status** — Pending, Scheduled, Posted, Aired (no post), Failed, or Archived
- **View link** — opens the Reddit discussion thread

From here you can retry failed posts, and the grid also shows any error messages if a post didn't go through.

### Schedule

Switch to the **Schedule** tab to see a chronological list of all upcoming episodes across all tracked shows. This view shows exactly when each post is scheduled so you can plan ahead.

### Settings

The **Settings** tab lets you configure global defaults:

| Setting | Description |
|---------|-------------|
| **Automatic Scheduling** | Toggle auto-posting on/off globally |
| **Auto Sync Episode Data** | How often to refresh episode data from providers (1–24 hours) |
| **Default Time Zone** | Time zone for displaying air times in discussion posts |
| **Default Post Lead Time** | How early to create posts before air time (0 min up to 2 hours) |
| **Default Post Flair** | Flair template applied to all discussion posts |
| **Notifications** | Toggle alerts for failed posts |

Per-show settings (lead time, sticky, contest mode, lock) override the global defaults — configure those when you track a show or from the show detail page.

## Data Sources

- [TVMaze](https://www.tvmaze.com/) — Western TV shows
- [AnimeSchedule](https://animeschedule.net/) — Anime, donghua, and airing schedule data
