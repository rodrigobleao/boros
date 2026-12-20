# 0110. Near-term backlog cards reach Ready by themselves, planned or interviewed first

- Status: accepted
- Date: 2026-12-20
- Extends: [0073](0073-automatic-backlog-promotion.md) (what happens to a near-term card the tick cannot promote as
  it is, and the wave of the last milestone)

## Context

ADR 0073 promotes the near-term backlog wave after wave, but only cards that already have a write scope and criteria:
any other "stays in the backlog and the head is told once", and the head was told not to promote cards itself. Parked
near-term cards are mostly reminders without a plan, so a wave of them never reached Ready and the user had to lick
them by hand. The wave rule also looked only at the milestone *after* the lowest one with open work, so the near-term
cards of the last milestone, or of the milestone that holds the open work, were never promoted. Both made the user
the bottleneck (principles 1 and 2).

## Decision

While a project eats or self-consumes (not basked, not eat-locked), its near-term backlog reaches Ready by itself
(`heart/backlog-pull.ts`, `scheduler/promotion.ts`, [principle 18](../principles.md)):

- **Waves until none is left.** The next wave is the lowest milestone, in version order, that holds near-term backlog
  cards and is not after the milestone right after the lowest one with open work. The lowest milestone's own
  near-term cards are a wave too, so the last milestone empties as well. `scheduler.wavePromoteAt` still gates it.
- **Complete cards** (a write scope and criteria) are promoted as they are, as ADR 0073 says.
- **Other near-term cards are pulled.** boros opens the card's chat in autonomous mode with `lick <ref>: <title>` and a
  brief: check the card against main (already met: `close_card` with the commit as evidence), against the other cards
  (a duplicate: merged into the other card and cancelled) and against the code (stale text, scope or dependencies:
  refreshed), then plan it and `promote_card`. A card that only lacks a write scope, criteria or a split is planned
  with no question. An open product or design decision goes through the existing interview: the judge answers each
  reversible question as a provisional decision the user may swap; only an irreducible one waits for the user, told as
  one question with its options and the recommendation.
- **Never a bottleneck.** A pull waiting for the user, failed or kept by its interview is parked: it holds no wave and
  no other card. Once the user answers in its chat, the head promotes it with no other command. A session that ends
  without promoting, closing, merging or keeping the card counts as failed: it is tried again after a growing wait,
  `PULL_ATTEMPTS` times, then listed in the digest with its reason and told to the head once. A change to the card's
  text or plan pulls it again.
- **Quota.** No pull opens while boros updates itself or the session window is at or above `feast.stopAtUsage`, the
  same stop as `lick all`; at most `interview.maxParallel.autonomous` run at a time per project. A pull refused for
  quota pauses like any head chat and resumes after the reset; one held at the stop opens at the first tick after it.
- **Digest.** Each pull's outcome is a digest note (planned and promoted, interviewed and promoted, closed as already
  done, merged into another card or cancelled); waiting and failed pulls are listed with the stuck cards; direct
  promotions keep their undo log entry.

## Consequences

- An eat empties the near-term backlog: the user parks in `long-term` (ADR 0109) what must wait for them.
- Planning sessions spend tokens on cards the user may never have looked at; the digest lists what each one did, and
  every promotion and provisional decision can be undone or swapped there.
- A complete card is not checked against main before promotion: its fang reports it as already done (`alreadyDone`)
  and its write scope is refreshed when it starts (FIX-107).
- A pull's state lives in kv; a restart settles a pull whose session was cut as a failed try.
