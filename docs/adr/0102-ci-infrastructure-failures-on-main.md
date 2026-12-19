# 0102. CI infrastructure failures on main are re-run, not fixed

- Status: accepted
- Date: 2026-12-18
- Refines: the red main of FIX-110 (no ADR of its own; see [a red main](../operations/a-red-main.md)) and the
  "CI that did not run" rule of FIX-97 on main.

## Context

A red main stops the line (FIX-110): its failed jobs run once again, then an incident opens, a critical FIX card is
filed and every new card waits. When the failure was GitHub's, not the project's (a 503 in checkout, a lost runner, a
platform cancellation), that FIX card had nothing to fix: FIX-299 was filed for a cancelled run on 693db7a, a fang was
paid to look for a cause that was not in the code, and the queue stood still meanwhile. boros#1421 taught the CI
classifier to tell these failures apart (`apps/heart/src/ci/classify.ts`) and added `ci.infraReruns`.

## Decision

**Main's red CI is judged by its cause.**

- **Project failure** (the classifier says code, or cannot tell): unchanged. Re-run once, then the incident, its FIX
  card and the hold.
- **Infrastructure failure in a run that did run** (a GitHub 5xx or network failure, a setup step, a lost runner, a
  platform cancellation): main's failed jobs run again, at most `ci.infraReruns` times (default 3). The first re-run
  is at once; each next one waits for the previous one to settle, 5 minutes after the first and doubling after each.
  No FIX card is filed, no incident opens and no card is held while it re-runs. A re-run GitHub refuses counts all the
  same, so the loop always ends.
- **Re-runs spent, main still failing**: every new card of that repository is held with the reason `CI
  infrastructure failing on main`, the digest gets a note, the project's head is told, and still no FIX card is filed
  and no fang starts: no code change fixes it. The hold lifts by itself when main's CI passes (a re-run from GitHub's
  side or the user, or a new commit).
- **CI that never ran** (billing, no runner, no step ran: FIX-97) stays the CI health's incident: a re-run cannot
  change it, so main is not touched.
- **A FIX card filed for a failure that was not the code's**: when main turns green at the very commit it was red at
  (no new code commit: its CI passed on a re-run), the incident closes and its FIX card is cancelled whatever its
  status, its running fang stopped, with the cause stated on the card.

An infrastructure failure on main never makes a card's own failed CI "main's doing": that blame stays with a project
failure (suspected or confirmed).

## Consequences

- Infrastructure blips on main cost a few re-runs instead of a FIX card and a stopped queue.
- A long GitHub outage still stops new cards, with a reason that says it is not the code's; boros does not re-run
  past `ci.infraReruns`, so main's CI passing again (or a re-run asked by hand) is what ends it.
- The state is a new `infra` phase of `main-health:<project>/<repo>` in the `kv` table; an older release reads it as
  green, so a rollback lifts the hold.
