# 0086. A quota_loop card retries by itself after the window resets

- Status: accepted
- Date: 2026-12-12
- Supersedes: [0040](0040-blocked-card-recovery.md) (the `quota_loop` row of its table: no automatic retry) and
  [0051](0051-durable-quota-wake-ups.md) (the line saying `quota_loop` has no automatic retry); both stay as written,
  and the rest of each still holds.

## Context

ADR 0040 gave `quota_loop` no automatic retry, and ADR 0051 blocks a card with that cause after three resumes each
refused within a minute. Nothing then brought the card back: it waited for a person, although the cause is only a
used-up window that resets by itself. That breaks the principle that no state waits for a person without a deadline
and an automatic next step (HEART-155).

## Decision

A stop with cause `quota_loop` is planned as an automatic retry (`RecoveryStore.plan`):

- due one minute after the window's next reset, read from the runtime's latest usage reading, when that reset is
  still ahead;
- otherwise due after `feast.quotaRetryMinutes`.

A retry refused again stops with the same cause and is planned the same way from the new reading, so a card is retried
at most once per reset. The cause stays at 0 in `RETRIES`: it has no attempt cap, its pace is the reset. While the
retry is pending the card is not reported by the Waiting on a human detector.

## Consequences

A quota_loop card no longer needs a person. A provider that keeps refusing without ever reporting a reset retries
every `feast.quotaRetryMinutes`, like any paused work. Each such retry costs one fang turn.
