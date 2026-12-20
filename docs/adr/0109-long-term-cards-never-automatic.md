# 0109. Long-term backlog cards are never started or promoted automatically

- Status: accepted
- Date: 2026-12-20
- Supersedes in part: [0073](0073-automatic-backlog-promotion.md) (dependency promotion: a long-term dependency of a
  Ready card is no longer promoted)

## Context

ADR 0020 gives the backlog two lanes: `near-term` (what comes next) and `long-term` (some day). ADR 0073 made the
heart promote, on its own, every backlog card a Ready card depends on, "directly or through other backlog cards",
whatever its lane. A long-term card is the user's way of saying "not now": a Ready card naming one in `dependsOn`
pulled it into Ready and started it, and the lane meant nothing. Wave promotion already left long-term cards alone;
nothing else said so, so every other path that moves or starts a card (self-consumption, an eat, blocked-card
triage, an operator's start, nightly grooming) had to be checked one by one (boros#1553).

## Decision

boros never moves a long-term backlog card to Ready or starts it by itself. Only the user does: with an explicit
`promote_card` (the head's action, asked for in a chat or an interview), or by moving the card to the `near-term`
lane, after which ADR 0073 applies to it as to any near-term card.

- **Promotion** (`scheduler/promotion.ts`): `dependencyPromotions` neither promotes a long-term dependency nor
  follows the backlog cards behind it; `planPromotions` drops any long-term card from what it returns, the one guard
  of every promotion the tick makes. Near-term dependencies are promoted as before.
- **Who is the user** (`heart/actions.ts`, `longTermRefusal`): `promote_card` on a long-term card, and an
  `update_card` that takes one out of the long-term lane, run only when the user asked for them in that chat (the
  `asked` of FIX-232: the turn answers the user's message), or when the user edits the lane on the board. The heart's
  own promotion, an acting operator, an analysis proposal applied by itself and a head's automatic turn are refused
  with the reason. Parking a card in the long-term lane is never refused: it releases nothing.
- **Grooming** (`loops/grooming-guard.ts`, ADR 0104): a grooming session may not send `promote_card` already; its
  `update_card` may not move a long-term card to the near-term lane either, since the tick would then promote it. It
  may still park a near-term card in the long-term lane.
- **A plan is older than its awaits**: the stored card decides again right before each promotion and each over-cap
  split (`stillDue`), in the replan before it creates pieces, in `launch` for a pick made earlier, and after triage
  prepared a split piece's retry. A card the user parked meanwhile stays parked.
- **Starts**: `Economy.eligible` never accepts a long-term card (under an eat or self-consumption), and
  `Heart.launch`, which every start passes, refuses one.
- **Triage**: blocked-card triage skips a card the user moved to the long-term backlog before it acted.
- **The Ready card it holds** (`longTermHolds`: directly, or through any unfinished card between them, so the hold
  outlives the promotion of a near-term card on the way) waits for the user, not for a slot. Its wait reason names
  the long-term card, the lane and the release (`longTermReason`) wherever it is told: a bite's answer and its queued
  reason and start condition, the digest (once, also beside an unproduced contract), the head (once per card and
  dependency) and `inspect_scheduler`. It does not keep an eat alive (`heldUntil`, `idleWithWork`, a pending scope
  decision) and holds no other card: waiting on an unmet dependency it competes for no files, it is not open work of
  its wave (`wavePromotions`), and it is no candidate for a circuit breaker's half-open try (`readyCached`).

## Consequences

- A long-term card means "only when the user says so", whatever depends on it.
- A Ready card can wait indefinitely on a long-term card; the digest and the head say which and how to release it
  (`promote_card`, or the near-term lane), so the wait is visible, never silent.
- A dependency chain through a long-term card stops there: the near-term cards behind it are not promoted for that
  Ready card either, since they could not unblock it.
