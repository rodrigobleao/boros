# 0040. Blocked-card recovery: a remedy per cause

- Status: accepted
- Date: 2026-12-08
- Amended by: [the note on self-healing CI](#note-self-healing-ci-heart-29) (`ci_failed`)
- Superseded in part by: [0062](0062-early-integration.md) (the remedy of the `conflict` cause: a conflict is found
  and resolved within the run, by the card's own fang, before the pull request and each review round)

## Context

A card the runner stopped stayed blocked until the user retried it, whatever the reason: a merge conflict with a card
that merged meanwhile, CI cancelled for want of a runner, a crash of the heart. Most of these need no judgement, and
principle "recover by itself" (ADR 0028) says boros should handle them and leave the user only what it cannot.

## Decision

Every stop names one cause from a closed union, stored per card (table `card_recovery`) and written in the issue's
stop comment. Each cause has its own remedy and retry cap:

| Cause | Remedy | Automatic retries |
| --- | --- | --- |
| `crash` | continue on the branch | 3 |
| `conflict` | squash and rebase on the default branch; a fang resolves what remains (`brain/protocols/conflict.md`) | 3 |
| `ci_failed` | fresh rebase, then the fang fixes the checks | 1 |
| `ci_cancelled` | CI runs again on the unchanged work | 3 |
| `out_of_scope` | widen the scope when HEART-27's rule grants every path without asking, else none | 3 |
| `no_changes`, `fang_blocked` | continue with the reason in the retry brief | 1 |
| `review_exhausted`, `quota_loop`, `budget_exhausted` | none | 0 |

- `fang_blocked` is only the fang reporting blocked. Stops the heart makes itself carry their own cause: an agent that
  fails `quality.cardFailureLimit` turns in a row is a `crash`; a run past its budget and its one extension is
  `budget_exhausted`, which is never retried automatically, since a retry would start a fresh budget and spend it
  again without the user.

- A retry is due `min(10 s × 2^(n−1), 300 s)` after the stop (n = attempts of that cause). The due time is an
  absolute timestamp in the database; the heart's tick starts due retries, so they survive a restart and no timer
  outlives a tick. A due retry goes through `prepareRetry` with the cause, continues on the card's branch and puts
  the cause and its remedy in the retry brief.
- A cause past its cap, or without a remedy, gets no retry: the digest lists the card with its cause, the attempts
  and the last stop reason. A card waiting for its retry is not in the digest.
- The user's retry, a cancel or a done card drop the card's recovery; a user retry counts every cause from zero.
  Cards blocked before this change have no stored cause and are never retried automatically.
- A conflict resolution merges only after CI is green on the resolved commit; a resolution that fails CI counts as
  an attempt of the conflict.

## Rejected

- **A generic retry of every blocked card.** The same run again does not fix a conflict, a scope violation or a
  failing check, and retrying a review that keeps requesting changes, a quota loop or an exhausted budget only burns
  tokens. Without a
  cause per stop, nothing bounds the attempts or says in the digest what is wrong.
- **Merging a resolution without CI.** A textually clean resolution can still break the build or another card's
  tests: the default branch must stay green, so the resolution is checked like any other change.

## Consequences

- Most blocked cards recover without the user; the digest only holds what needs a person.
- A new stop site must name its cause (the type requires it); a new cause needs a row here and a cap in
  `pipeline/recovery.ts`.
- A force-push after a squash-rebase rewrites the pull request's history; the card merges by squash anyway.

## Note: self-healing CI (HEART-29)

This supersedes the `ci_failed` row of the table above where the two differ; the rest of the decision stands.

- A red pull request is first healed inside the run, while the card's fang is live. If only known flaky jobs failed,
  they run once more on the same commit. Otherwise the fang gets the failed jobs' logs and fixes them, or reports the
  failure unrelated, which also runs them once more. The card stops after 3 failed attempts.
- That stop is a `ci_failed` with no automatic retry: it goes straight to the digest. This also holds when the red
  commit was a conflict resolution.
- The table's remedy and its 1 retry remain for a `ci_failed` the run could not heal or verify:
  - no fang is live to fix it (an approved merge resumed after a restart);
  - the backend reports no per-job CI, or no job it reports has failed;
  - a job that failed before a fix did not run, or did not succeed, on the fix commit.
- A conflict resolution that fails CI still counts as an attempt of the conflict when the run could not heal it.
