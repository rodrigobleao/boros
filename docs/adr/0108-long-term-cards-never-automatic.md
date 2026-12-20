# 0108. Long-term backlog cards are never started or promoted automatically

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
- **Grooming** (`loops/grooming-guard.ts`, ADR 0104): a grooming session may not send `promote_card` already; its
  `update_card` may not move a long-term card to the near-term lane either, since the tick would then promote it. It
  may still park a near-term card in the long-term lane.
- **Starts**: `Economy.eligible` never accepts a long-term card (under an eat or self-consumption), and
  `Heart.launch`, which every start passes, refuses one.
- **Triage**: blocked-card triage skips a card the user moved to the long-term backlog before it acted.
- **The Ready card it holds** waits for the user, not for a slot: its wait reason names the long-term card and the
  lane (`longTermReason`), the head is told once per card and dependency, the digest lists it once, it does not keep
  an eat alive (`heldUntil`, `idleWithWork`) and, waiting on an unmet dependency, it competes for no files.

## Consequences

- A long-term card means "only when the user says so", whatever depends on it.
- A Ready card can wait indefinitely on a long-term card; the digest and the head say which and how to release it
  (`promote_card`, or the near-term lane), so the wait is visible, never silent.
- A dependency chain through a long-term card stops there: the near-term cards behind it are not promoted for that
  Ready card either, since they could not unblock it.
