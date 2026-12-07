# 0032. The tick decides from a local card cache, reconciled with GitHub

- Status: accepted
- Date: 2026-12-07

## Context

Cards live in GitHub issues. The heart keeps a local copy of them, but the scheduler tick still lists every hungry
project's cards on GitHub before it decides. This ties each decision to the network and the API rate limit, and the
cost grows with the number of projects and with how often the loop runs.

## Decision

**The tick decides from the local cache and never waits for GitHub.** GitHub stays the source of truth: a reconcile
step brings the cache up to date.

- **Reconcile** runs per project every 60 s, and immediately after boros itself changes a card.
- Requests are **conditional** (ETag): an unchanged answer leaves the cache as it is. When GitHub sends
  `x-poll-interval`, boros never polls that resource more often than it asks.
- **Events only wake the loop.** The loop is level-triggered: each pass reads the whole current state from the cache,
  and no event carries a change that the loop applies. A lost, repeated or late event therefore cannot leave a wrong
  state behind.

## Rejected alternatives

- **Webhooks:** GitHub must reach a public endpoint, and the heart is reachable only privately (this Mac and its
  tailnet). Missed deliveries would still need a periodic reconcile.
- **Listing on every tick** (today's): simple and fresh, but spends requests when nothing changed.

## Consequences

- Ticks are fast and keep working on the last known cards while GitHub is slow or unreachable.
- A change made outside boros (an edited, closed or new issue) is seen at the next reconcile: up to 60 s later, or
  longer when GitHub asks for it.
- Every path that changes a card must trigger the reconcile, or the tick acts on the old card for up to a minute.
- GitHub does not count an authorized `304 Not Modified` against the primary rate limit, so idle projects cost
  little. An ETag covers one page of a list: a paginated list needs one per page.
