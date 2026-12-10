# 0061. Early integration: a card's branch sits on the default branch before its PR and each review round

- Status: accepted
- Date: 2026-12-10
- Supersedes in part: [ADR 0040](0040-blocked-card-recovery.md), the remedy of the `conflict` cause

## Context

A card's branch stayed where its run started until the merge rebased it (ADR 0057). When another card merged into a
file it also changed, the merge found the conflict, blocked the card for `conflict`, and the remedy of ADR 0040 started
a new fang session on a retry to resolve it. That new session knew nothing of the work, the conflict was found only
after every review round had passed, and the reviewer read a diff against a default branch that no longer existed.

## Decision

The runner brings the card's branch onto the current default branch (fetched first) at two more points, with the same
fang that did the work:

- **Before the pull request**, right after the fang's report is committed and before the write-scope check, so a
  resolution is held to the scope too.
- **Before every review round** (and before the review after the rescue round), so the reviewer's diff is taken
  against the default branch the branch now sits on.

Each time the branch's new migrations are first renumbered after the default branch's highest and their registries
merge with git's union driver, as at merge (ADR 0057); then the branch is rebased, squashed into one commit when a
plain rebase conflicts (`integrateOnto`, `pipeline/recovery.ts`). Lockfiles are regenerated as in the conflict remedy
(FIX-87). The conflicts left go to the card's live fang session with the conflict protocol
(`brain/protocols/conflict.md`); the heart finishes the rebase and pushes. A conflict the fang cannot resolve (it
reports blocked, or markers remain) stops the card for `conflict` with its report as the reason, which ADR 0040's
recovery then handles.

A card that started from a queued dependency's branch (FIX-57) is not integrated early: rebasing it would rewrite the
dependency's commits into its own work. Its merge integrates it, once the dependency merged or left the queue.

The merge-time `bringUpToDate` is unchanged: it still runs inside the merge and still fails closed on a conflict,
which stays a `conflict` stop handled by ADR 0040's remedy. This supersedes ADR 0040 only where a conflict is now found
and resolved: within the run, by the same fang, before the pull request and each review round, rather than by a
retry with a new session after the merge failed.

## Consequences

- Most conflicts are resolved while the fang still holds the card's context, and before reviewers spend a round.
- A review never reads a diff against a stale default branch; CI on the pull request runs on top of the current one.
- Each integration may rewrite the branch: the heart force-pushes, as the conflict remedy already did; cards merge by
  squash anyway.
- A fetch and a rebase more per review round: cheap when nothing moved (`merge-base --is-ancestor`).
