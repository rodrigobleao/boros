# 0082. A broken release's culprit card is reverted and runs again

- Status: accepted
- Date: 2026-12-12

## Context

A release that does not stay up, fails its boot probe ([ADR 0076](0076-release-proves-the-board.md)) or does not
load is rolled back or refused ([ADR 0014](0014-boros-repairs-itself.md), ADR 0061), and its tag is never tried again.
The change that broke it stays on `main`, so the next release carries it too, and until now only a rescue started by
the user removed it (principle: the user is never the bottleneck).

## Decision

boros traces a broken release to the cards merged between it and the release that ran before (squash commits whose
subject is `type(<ID>): …`), and acts only when there is exactly one (HEART-96):

- **One card:** boros reverts that card's squash commit on a branch from `main` and opens a pull request
  (`Revert "<subject>"`), which merges through the merge lock once CI is green, without a review round: the revert
  restores code that was released before. The card is reopened as `blocked` with cause `broke_self_update`; its stop
  comment holds the failing step, the load check's output and the revert's link. Once the revert merges, the card
  restarts from scratch, from the new `main`, on a new branch, with the failure as its brief.
- **Several cards, or none:** nothing is reverted; the incident lists them.
- **A card that broke two releases** is reverted again but not run again automatically: its stop goes to the digest.
- Each broken release is told once: one incident (detector `self-update.culprit`, keyed by the failing commit,
  severity `warning`, raised and quiet at once so it resolves by itself), one passive notification (`card.handoff`)
  and one note in boros's digest. It replaces the rolled-back heart's `heart.problem` about the rollback and the
  updater's about a refusal, both time sensitive. No user action is needed.

Broken releases reach this from the rolled-back boot (the deploy record) and from the updater, which hands over a
release it refuses for good because it did not install, load or build (`Updater.handRefusals`, with the failing step
and its whole output). The updater then sends no `heart.problem` of its own: the culprit's notification is the
one notification, on both paths. A heart without boros's own project takes nothing, and the updater and the rolled-back
heart tell the user as before. Each broken release is handled once, as a job in the kv table that a restart resumes
where it stopped.

## Consequences

- A broken release fixes itself on `main` without the user, and its card gets a second chance with what failed.
- A revert that conflicts with `main`, or whose CI is red, is not merged: the incident says the change stays on
  `main` and needs a fix.
- Several cards merged between two releases leave the culprit to a person or a rescue: boros never guesses.
