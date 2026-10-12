# Deployment

## Prerequisites

- Node.js >= 22.6
- A Reddit Devvit account
- Reddit subreddit with moderator permissions for testing

## Local Development

```sh
# Install dependencies
npm install

# Run type checking
npm run test:types

# Run linter
npm run lint

# Run unit tests
npm run test:unit

# Build everything
npm run build
```

## Devvit Playtest

```sh
npm run playtest
```

This deploys the app to Reddit's Devvit sandbox for testing in a live subreddit.

## Publishing

```sh
npm run publish
```

This runs clean + build + `devvit publish`.

## Checking Installed Versions

Reddit does **not** update communities automatically after a publish — each
subreddit stays on the version it was installed with until it is updated
([Devvit FAQ](https://developers.reddit.com/docs/guides/faq)). After publishing,
list every community that is behind:

```sh
npm run check:installs
```

The report prints one row per community with the installed version, the latest
published version, and an `OUTDATED` status, plus the exact
`npx devvit install r/<subreddit> <app>@<version>` command for each community
that needs updating.

- Communities where another mod installed the app are listed in
  `scripts/installed-communities.json` — add new subreddits there (the Devvit
  API cannot discover installs made by other accounts).
- Installs made from this account are discovered automatically, and extra
  subreddits can be passed as arguments: `npm run check:installs -- kdramas`.
- A row showing `no data` means the install is not visible to your account.
  Check those — and use the blue **Update** button — in the
  [App Directory](https://developers.reddit.com/apps) under
  **Installed in communities**.
- The exit code is `0` whenever a report is produced (even if communities are
  outdated) and `1` only when the report itself could not be produced.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | Server port |
| `DEBUG` | `false` | Enable verbose logging |

## Testing in Production

1. Install the app in a test subreddit
2. Verify the app creates a post on install
3. Search for a show and save it
4. Verify tracked shows appear in the list
5. Monitor events via the log handler audit trail

## Rollback

To roll back a published version:

```sh
devvit publish --version <previous-version>
```

## Monitoring

Post-deployment monitoring relies on:

1. **Event audit trail** — all domain events are logged with correlation IDs
2. **Metrics** — counters for shows, episodes, posts, failures (TODO: Prometheus endpoint)
3. **Logging** — structured JSON logs with levels (TODO: log shipping)