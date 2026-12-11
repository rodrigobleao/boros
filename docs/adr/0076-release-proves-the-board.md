# 0076. A new release proves it can read and write the board

- Status: accepted
- Date: 2026-12-11

## Context

After a self-update the deploy guard ([ADR 0014](0014-boros-repairs-itself.md)) rolls a release back only when it
does not stay up: a boot that lives for two minutes counts as healthy. A release that boots but cannot list a project's
cards, cannot write, or fails its tick over and over stays, and the user finds out from a stream of `heart.problem`.
The in-memory GitHub fake every test uses can also drift from GitHub without any test noticing.

## Decision

A boot after a self-update is healthy only when it passes the **boot probe** and no **problem burst** comes within the
burst window (5 minutes); otherwise it rolls back through the existing path.

- **Boot probe** (`apps/heart/src/update/boot-probe.ts`): for each project, list its cards from their storage (never
  the cache) and write and read back a harmless value: an entry of the GitHub outbox
  ([ADR 0067](0067-github-client.md)), added, read back and removed in one transaction, so no replay ever sends it.
  Then one full tick. A failure counts only when the network is up; after three failures the release is broken.
- **Problem burst** (`apps/heart/src/update/boot-probe-burst.ts`): five identical `heart.problem` notifications
  (same title and text) within the window. The heart reads them from the event log
  ([ADR 0072](0072-event-driven-core.md)), as the consumer `boot-probe.problems`.
- **Rollback:** the heart uses up the update's boot attempts in `deploy.json`, with the reason, checkpoints its running
  cards and restarts. At the next boot the deploy guard rolls back as for a release that did not stay up (previous tag,
  stable after two failing dailies, never below the schema floor) and blocks the tag. The rolled-back heart sends the
  one notification, naming the reason.
- **Contract suite** (`apps/heart/test/contract`): a scheduled workflow (`.github/workflows/github-contract.yml`) runs
  one scenario (create, list, move, rewrite, comment on and cancel a card) on the GitHub port backed by the fake and on
  GitHub, against a sandbox repository and its board. Its files end in `.contract.ts`, so unit tests never run it.
  Without the `BOROS_CONTRACT_TOKEN` secret it is skipped and says why. When the two sides disagree it files one FIX
  card on boros's board (later runs comment on it while it is open) and fails.

## Consequences

- An update is reported as done after the burst window (5 minutes) rather than 2 minutes.
- A release that cannot reach its board is undone by itself, without the user.
- A boot during an outage waits for the network before it can be proven; meanwhile its record stays, and a crash still
  counts as a failed boot.
- The contract suite needs a token with the `repo` and `project` scopes and a sandbox repository; it writes cards
  there on every run (closed at the end).
