# 0079. Merge-lock conflicts are resolved in the card's live run

- Status: accepted
- Date: 2026-12-11
- Supersedes: [0062](0062-early-integration.md), only its paragraph on the merge-time `bringUpToDate`

## Context

ADR 0062 brings a card's branch onto the default branch before its pull request and before each review round, and
kept the merge-time `bringUpToDate` (inside the merge lock) failing closed on a conflict: a conflict found there
stopped the card for `conflict`, and a new run with a new session resolved it (ADR 0040). Another card often merges
between the last review and the merge, so cards stopped at the very end of a run, and lost their fang's context, for
conflicts that the live fang could have resolved, or that a squashed rebase would have applied with no help at all.

## Decision

Inside the merge lock, a plain rebase that conflicts is tried again with the branch squashed into one commit, as early
integration does. When it applies, the card merges in the same run with no agent turn.

When conflicts remain and the card's fang is live, the rebase is left (the branch stays squashed), the lock is released
and the same fang gets the conflict turn (`RunnerCi.resolveLockConflict`, `pipeline/ci-heal.ts`). The heart finishes
the rebase, pushes the resolution, waits for CI on it and tries the merge again, at most `RETRIES.conflict` times in a
run; only after that does the card stop for `conflict`. A resolution that changes only the conflicted files (compared
with git's own merge, `resolutionChanges`) is not reviewed again; one that changes other files is reviewed (and asks
for approval again where the card's risk needs one).

A failed migration or ADR renumbering, a branch that cannot leave a dropped queued dependency, or a card without a live
fang (main red, a CI incident) stops as before.

## Consequences

- Late conflicts no longer cost a new run; the fang that wrote the change resolves them.
- A card can hold its run longer at the merge while it resolves; other cards merge meanwhile, since the lock is free.
- Each in-run resolution may meet a newer default branch: the limit keeps a busy file from looping forever.
