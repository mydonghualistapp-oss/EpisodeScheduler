# Privacy Policy — Episode Scheduler

_Last updated: November 30, 2026_

Episode Scheduler ("the App") is a Reddit app built on Devvit that helps subreddit moderators schedule and post automated episode discussion threads for TV shows, anime, and donghua.

## What data the App accesses

- **Reddit account data**: The App operates through Reddit's Devvit platform and only accesses the Reddit data necessary to function as a moderator-installed app — creating posts, reading subreddit/post metadata, and acting under the permissions granted at install time. The App does not request access to your Reddit password, private messages, or account beyond what Devvit's permission system exposes.
- **Show tracking data**: When a moderator searches for and tracks a show, the App stores the show's public metadata (title, network, air schedule, provider ID) and the associated post schedule. This data is used solely to determine when to post episode discussion threads.
- **App settings**: Configuration set by moderators (post lead time, flairs, timezone, post templates) is stored to control the App's posting behavior.

## Third-party data providers

To fetch show and episode metadata, the App makes outbound requests to:

- [TVMaze](https://www.tvmaze.com/) (`api.tvmaze.com`)
- [TVDB](https://thetvdb.com/) (`api4.thetvdb.com`)
- [AniList](https://anilist.co/) (`graphql.anilist.co`)
- [AnimeSchedule](https://animeschedule.net/) (`animeschedule.net`)
- [SIMKL](https://simkl.com/) (`api.simkl.com`)

These requests only include the search terms or show identifiers needed to retrieve metadata (titles, air dates, episode numbers, artwork). No Reddit user-identifying information is sent to these providers. Each provider has its own privacy policy governing how they handle request data on their end.

## Data storage

Tracked shows, schedules, and settings are stored using Reddit's app-data storage (Redis) provided by the Devvit platform, scoped to the subreddit where the App is installed. This data is retained for as long as the App remains installed on that subreddit. When the App is uninstalled, the data becomes inaccessible through the App; the Devvit platform may retain backup copies for a limited period as part of normal platform operations.

## Data the App does not collect

The App does not collect analytics on individual Reddit users, does not use tracking cookies, does not sell or share data with advertisers, and does not use collected data to train AI or machine learning models. All telemetry and metrics systems in the App are stubs and do not transmit any data externally.

## Changes to this policy

This policy may be updated as the App's functionality changes. Material changes will be reflected in this document with an updated "Last updated" date.

## Contact

Questions about this policy can be directed to the App developer via Reddit: u/MyDonghuaList.