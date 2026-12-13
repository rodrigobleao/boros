# 0089. Work without GitHub up to the merge

- Status: accepted
- Date: 2026-12-13

## Context

FIX-77 paused boros whenever GitHub could not be reached: running cards were held, nothing new started. Most of a
card's work needs no GitHub: the fang edits files, the heart checks scope and proof. Only the push, the pull request,
CI and the merge do.

## Decision

While GitHub is unreachable boros keeps working up to the merge, and nothing is ever pushed or merged without it.

- A card whose run finishes joins the **local merge queue** (`connectivity/integration.ts`, kept in `kv`) in the order
  it finished, instead of pushing and opening its pull request. Its run ends held with its work kept; on return it
  resumes and opens its pull request after the cards queued before it opened theirs. It merges only through the hosted
  CI and the usual merge queue (ADR 0067 and FIX-57); a card that fails there makes the cards stacked on it rebase on
  main without its commits.
- The **integration branch** `boros/integration` is the default branch with the queued cards merged on top, built
  locally (`merge-tree`) and never pushed. A new card that depends on a queued card, or writes its files, starts from it;
  a queued dependency does not hold its dependents.
- New cards start from the card cache for `github.offlineStartHours` (default 4) after the outage began; past that the
  cached priorities are too old and only cards under way continue. While GitHub is reachable but answers board writes
  with server errors, a starting card is still held until a write succeeds (FIX-171): the window covers lost
  connections only.
- Every queued GitHub write has an **idempotency key**; one already applied is never sent again after a restart.
- On return a **field-level resync** runs before the queued writes are applied (`connectivity/resync.ts`), merging
  GitHub's card with the heart's against the version the heart last read: a card closed, deleted or cancelled on GitHub
  wins (its run stops, its branch is kept, its writes are dropped); a status the user set wins; a field changed on one
  side takes that side; one changed on both keeps GitHub's, and a changed write scope or criterion goes back to the
  fang; a dependency added on GitHub makes a queued card wait before its pull request; a closed pull request stops the
  card. The notification and the log report what was dropped or conflicted.

## Consequences

Offline time is no longer idle time, at the cost of a card possibly doing work GitHub's edits make obsolete; the resync
limits that to stopping it. A fang resumed after the hold repeats its last report turn. Supersedes the "nothing new
starts" rule of FIX-77 ([losing the internet](../operations/losing-the-internet.md)).
