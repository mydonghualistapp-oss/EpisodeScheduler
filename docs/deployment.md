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