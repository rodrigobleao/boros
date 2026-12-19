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
mitigates, fixes and verifies. The decision is that every type starts in shadow mode: its tool calls are recorded as a
proposal and scored at the incident's close; consecutive hits promote it to acting, and a miss in acting mode demotes
it (boros#1454). That record and its scoring exist, but the running operator's tools are not wrapped by it yet (the
heart builds the operator without its shadow record): until that is wired, an enabled operator acts at once.
The kill switch, an open breaker and `incidents.operator.enabled: false` stop it.

**Its budget** (`operator/budget.ts`, settings `feast.operator`):

- Each operator turn is charged: the turn as it is sent, its tokens once it ends. Past `turnsPerHour` turns in the
  last hour (12) or `tokensPerDay` tokens in the last 24 hours (2,000,000), an incident that would wake the operator
  waits in a queue instead (`Operator.wake` asks `OperatorBudget.admit`).
- Once there is room, the most severe waiting incident goes first, by the severity it has then, the oldest among
  equals: every tick drains the queue (`Operator.drain`). An incident resolved meanwhile is forgotten.
- Once any quota window of its runtime (session or weekly, the vendor-neutral shape) reaches `quotaGuard` (0.9),
  only flow-stopping incidents (critical) wake it; the others wait until the window has room. An unknown use never
  holds.
- The ledger and the queue live in kv, so a restart neither forgets what was spent nor drops what waits.

**A diagnosis before the rewrite** (`operator/blocked-retry.ts`, runbook `brain/runbooks/review-exhausted.md`). A card
blocked for `review_exhausted` after its rescue round, or blocked with no recorded cause (`unrecorded`: boros could not
diagnose it), with no automatic retry pending, gets one operator turn before the ladder takes it. The operator reads
four things: the stop reason, the review findings of its pull request, the CI log (what `inspect_ci` reads) and the
diff. Each reading is quoted up to 20,000 characters; a longer one is cut (a log keeps its end, the others their
start) with a line saying how much was left out. It answers with a `boros-instruction` block: what exactly to change,
what not to touch, and how to know it is done (each at most 1,000 characters). The card is retried on its branch with
that instruction, as the ladder's rewrite retries a card (its recovery is kept, so a second stop still counts); the
instruction never exceeds `retry_card`'s 4,000 characters: a stop reason too long for it is cut, saying so. Once per
card and situation, marked before the session starts, so a restart never repeats it. A diagnosis that fails (no valid
block, a failed turn, an error) retries nothing: the card stays blocked and the ladder's rewrite rung takes it after
its grace, as before. A card that blocks again for the same situation goes to the ladder too.

What the diagnosis never does:

- It never takes a stop that needs an irreversible step (deleting data, credentials, publishing): ADR 0095 leaves
  those to the user, with the ladder as the only fallback.
- It never applies an instruction to a stop it was not written for (ADR 0069): the card, its stop and the operator's
  stops are read again before the session starts and before the retry is applied, and an instruction for a card that
  was retried, cancelled or stopped again, or written while the kill switch engaged, is dropped.
- It never logs a runtime's output as it came: what a failed diagnosis writes to the log, the head's note and its kv
  mark has secrets masked and is cut to 300 characters.

**Where it runs.** The heart module `heart/operator-loop.ts` builds both and hands the budget to the operator. The
tick drains the budget's queue, then reads each project's cards for the ladder through the diagnosis, in the ladder's
own background pass: a card the diagnosis retried is Ready by the time the ladder looks. The diagnosis session is
read-only (a judge's kind, no action tools), routed by the `operator` row. While the operator is off (the default),
stopped, or past its budget (a diagnosis counts like a warning at the quota guard), nothing is diagnosed and the
ladder takes the card after its grace, as before.

## Consequences

- The operator's cost is bounded before it runs, and near the end of a quota window it spends only on what stops the
  flow; a queued incident is handled later, never lost.
- A blocked card gets a retry with a specific instruction before its brief is rewritten, so the rewrite, split and
  cancel rungs come only when an informed retry did not help.
- One more session per blocked card of those two situations, charged to the operator's budget.
- The budget settings live in `feast` (quota-side), not in `incidents.operator`; both sections describe the operator.
