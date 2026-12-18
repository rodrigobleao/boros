# 0098. Update now: the user can close the patch batch window early

- Status: accepted
- Supersedes in part: [0078](0078-patch-releases-batched-from-main.md) (the batch window's exceptions: only a critical
  card, a rescue or a change to the update or recovery code skip the wait)
- Date: 2026-12-18

## Context

ADR 0078 makes a due patch release wait `release.patchBatchMinutes` (default 60) from the first commit that made it
due, so a burst of fixes costs one release and one restart. Only a critical card, a rescue or a change to the update or
recovery code skips the wait. The user had no way to ship a fix they were waiting for sooner without marking a card
critical after the fact. And once the window closed, a release held back by main's CI or a retry still showed its past
time (boros#1390).

## Decision

The user can close the batch window at once: **Update now** next to the `update batched` line on the board,
`boros release now` on this Mac, `POST /api/cli/release/now` (CLI token) or `POST /api/release/now` (an app session,
no Face ID). The request is stored with the batched commits it covers (`release:batch-now`), and the release service's
"batch due" check treats it as a closed window. Nothing else changes: main's CI must be green, the release pull
request merges only after green CI, the kill switch and offline still hold the release, and the updater applies the
new tag at its safe drain (it still waits for cards in review).

- A second request, while the first is pending or a patch release is already due at once, answers that it is already
  going out and opens no other release.
- The request ends once none of its commits is left in the batch: a fix merged after it waits for its own window,
  even across a restart or a release pull request someone else merged.
- With nothing batched (an urgent patch due at once with no batched commit included), it answers that nothing is
  batched and starts nothing.
- Once the window closed or Update now was asked for, the board and `boros status boros` say why the release waits:
  main's CI, a retry after a failed step, a release in progress, the kill switch, boros offline, or going out now.

## Consequences

A fix the user is waiting for reaches the heart in one release cycle instead of up to an hour. The batching of
ADR 0078 still holds by default. Every early release still costs a restart, and only the user can ask for one. The
board's `FeastUpdate` gains an optional `release` field (`requested`, `waiting`), so older clients keep working.
