# 0103. The operator loop: budgeted, shadow before act, and a diagnosis before a rewrite

- Status: accepted
- Date: 2026-12-19
- Extends: [0043](0043-head-operator.md) and [0087](0087-boros-own-agents.md) (the operator's budget, part 3, and
  its gating, part 7), and [0069](0069-autopilot-escalation-ladder.md) (a rung before the rewrite)

## Context

The operator (HEART-130) wakes on an incident's opening, acts through the head's tools and reports in four steps;
its shadow mode and verification came with boros#1454. Two things were left: what it may spend (ADR 0087 part 3), and
what it does for a blocked card. A card blocked for `review_exhausted`, or for a stop boros could not diagnose, went
straight to the ladder's rewrite rung (FIX-61): a brief rewritten from the stop reason alone, without anyone reading
the findings, CI and the diff together. FIX-61's own card stayed blocked through rewrites that repeated the reason it
stopped for.

## Decision

**The loop.** An incident opens; its type's remedy is code (no session), or it wakes the operator, which diagnoses,
mitigates, fixes and verifies. Every type starts in shadow mode: its tool calls are recorded as a proposal and scored
at the incident's close; consecutive hits promote it to acting, and a miss in acting mode demotes it (boros#1454).
The kill switch, an open breaker and `incidents.operator.enabled: false` stop it.

**Its budget** (`operator/budget.ts`, settings `feast.operator`):

- Each operator turn is charged with its tokens. Past `turnsPerHour` turns in the last hour (12) or `tokensPerDay`
  tokens in the last 24 hours (2,000,000), an incident that would wake the operator waits in a queue instead.
- Once there is room, the most severe waiting incident goes first, the oldest among equals.
- Once any quota window of its runtime (session or weekly, the vendor-neutral shape) reaches `quotaGuard` (0.9),
  only flow-stopping incidents (critical) wake it; the others wait until the window has room. An unknown use never
  holds.
- The ledger and the queue live in kv, so a restart neither forgets what was spent nor drops what waits.

**A diagnosis before the rewrite** (`operator/blocked-retry.ts`, runbook `brain/runbooks/review-exhausted.md`). A card
blocked for `review_exhausted` after its rescue round, or blocked with no recorded cause (`unrecorded`: boros could not
diagnose it), with no automatic retry pending, gets one operator turn before the ladder takes it. The operator reads
four things: the stop reason, the last review findings in full, the CI log (`inspect_ci`) and the diff. It answers
with a `boros-instruction` block: what exactly to change, what not to touch, and how to know it is done. The card is
retried on its branch with that instruction (`retry_card`). Once per card and situation, marked before the session
starts, so a restart never repeats it. A diagnosis that fails (no valid block, a failed turn, an error) retries
nothing: the card stays blocked and the ladder's rewrite rung takes it after its grace, as before. A card that blocks
again for the same situation goes to the ladder too.

**Not applied yet.** The two modules are complete and tested on their own; calling the budget from the operator's
wake-up and charging its turns, and running the diagnosis pass in the tick before the ladder, is wiring in
`heart.ts` and `operator/index.ts`, which a follow-up card does.

## Consequences

- The operator's cost is bounded before it runs, and near the end of a quota window it spends only on what stops the
  flow; a queued incident is handled later, never lost.
- A blocked card gets a retry with a specific instruction before its brief is rewritten, so the rewrite, split and
  cancel rungs come only when an informed retry did not help.
- One more session per blocked card of those two situations, charged to the operator's budget.
- The budget settings live in `feast` (quota-side), not in `incidents.operator`; both sections describe the operator.
