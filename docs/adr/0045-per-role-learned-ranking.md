# 0045. Per-role routing ranking learned from cost per merged card

- Status: accepted
- Date: 2026-12-08
- Extends: [0031](0031-ai-list-and-routing.md)

## Context

ADR 0031 takes the first eligible entry of one list, so one order serves every role, whatever each model turns out to
cost there. The usage ledger (HEART-16) now records every model call with its API-equivalent cost, and principle 11
asks to measure what happened rather than estimate before.

## Decision

**The AI list stays the user's order and the hard filter; among the eligible entries the heart applies an order it
learns for each role.** Learning never edits the list.

- **Filter first:** capabilities, `riskCeiling`, enabled, isolation and cooldown decide who is eligible, as before.
  The learned order never makes an entry eligible.
- **Measure:** entries are keyed by (runtime, model, role) and ranked by API-equivalent cost per first-pass merged
  card, over a 30-day window of the usage ledger. Lower ranks first.
- **Success** is a card that merged without a merits retry: a card that was blocked, needed a fix round or went to a
  judge is a failure. Availability failures (quota, outage, cooldown) count for nothing.
- **List order wins without evidence:** entries below a minimum sample count, or within a margin of each other, keep
  the user's order.
- **Audited, not approved** ([ADR 0026](0026-audit-instead-of-approval.md)): each applied change of order is recorded
  in the digest's undo log and can be undone.

## Rejected alternatives

- **Reordering the global list:** overwrites the user's choice, and what is cheapest in one role says nothing of another.
- **Success rate only:** always favours the strongest model, however much more each merged card costs with it.
- **Suggest and wait:** an order is reversible, so waiting for approval goes against principles 1 and 2.

## Consequences

- Each role can settle on its own cheapest model without the user editing settings.
- ADR 0031's other rules stand: a task that fails on its merits never switches model, and review still prefers a
  different family than the author's.
- Only entries that run gather samples, and nothing here makes the heart try the others: one that never gets work
  keeps its list position.
- The ledger has no role column (it comes from the call's session), and a call of unknown cost is never counted as free.
- The implementing card sets the minimum sample count and the margin, and must keep an undone change from being
  applied again by the next ranking.
