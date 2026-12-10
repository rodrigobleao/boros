# 0067. One GitHub client for the whole heart

- Status: accepted
- Date: 2026-12-10

## Context

The heart reaches GitHub from many places at once: card storage (REST and GraphQL), CI reads and reruns, merges,
releases, comments. Each built or borrowed an Octokit, and Octokit's default throttling (one retry, then the error)
spoke for none of them as a whole. Bursts of writes trip GitHub's secondary rate limits, a `retry-after` answer only
delayed the one request that got it while the others kept hitting the limit, nothing tracked how much of the hourly
budget was left, and a comment the heart was sending when it was killed was either lost or, sent again by hand, posted
twice.

## Decision

Every GitHub request of the heart goes through one client, `apps/heart/src/github/client.ts`; nothing outside
`apps/heart/src/github/` imports Octokit or calls REST or GraphQL (`github/boundary.test.ts` enforces it).

- **Serial queue**: one request in flight at a time. Queued writes (`POST`/`PATCH`/`PUT`/`DELETE`, GraphQL
  mutations) go before queued reads.
- **Spaced writes**: at least `github.writeSpacingMs` (default 1000 ms, GitHub's guidance) between two writes.
- **Retry-after**: a 403 or 429 that is a rate limit pauses the **whole queue** for `retry-after` seconds, until
  `x-ratelimit-reset` when the budget is exhausted, or 60 s for a secondary limit that names no time; the request is
  then sent again, up to `github.rateLimitRetries` times. Any other error reaches the caller at once. Octokit's own
  throttling is off and its retry plugin leaves 429 to the queue.
- **Rate budget from headers**: the queue keeps each resource's `x-ratelimit-*` (core, graphql). While a budget is at
  or below `github.readReserve`, reads fail at once with `RateBudgetError` (the reconciler tries again later) and the
  remaining requests are kept for writes; a write waits for the reset only when nothing is left.
- **Write outbox**: a comment is recorded in `github_outbox` before it is sent, with a marker (`<!-- boros-outbox:<id>
  -->`) appended to its body, and forgotten once GitHub answered. At the first GitHub use after a start, entries an
  earlier process left are replayed: a comment whose marker is already on the issue is only forgotten, any other is
  sent. A comment that fails while the heart runs is not kept: its caller gets the error, as before.

## Consequences

- Bursts no longer trip secondary limits, and a rate limit slows the heart down instead of failing card work.
- Requests no longer run in parallel: a slow request (a CI log download) delays the ones behind it. The queue is per
  process; the CLI builds its own client with the default limits.
- A kill -9 between recording a comment and GitHub's answer no longer loses it nor posts it twice. Only comments go
  through the outbox; other writes (labels, fields, merges) are idempotent or re-derived by the reconciler and the
  runner's recovery.
- The settings `github.writeSpacingMs`, `github.rateLimitRetries` and `github.readReserve` tune the client.
