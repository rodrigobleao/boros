# 0099. Features yield to fixes under a burned error budget

- Status: accepted
- Date: 2026-12-18
- Extends: [ADR 0097](0097-multi-window-error-budget-burn.md) (multi-window burn), which stays in force.

## Context

While an SLO burned over both windows (ADR 0097), the error budget policy (boros#1199) held every feature card of the
boros project. With only features Ready, nothing started, the eat ended idle and boros waited, sometimes for a day, for
the budget to recover by itself: the hold that should make room for fixes stopped all work instead (boros#1399).

## Decision

Under a burned budget, features **yield** to fixes instead of stopping. A feature waits only while a non-feature card
(fix, perf, chore…; Ready, no pending dependency, no scope conflict) can start and takes the free slot. When none can,
at most `slo.burnFeatureSlots` (default 1) features run at the same time while the budget burns, and the next waits
until one ends. Fixes still go first, then the other non-feature types, then features.

A feature a named bite or a restart asked for, or one holding a budget pass (boros#1351), starts as before and does not
count against the limit. When ADR 0097 says the budget burns, and how the windows are named, is unchanged.

The planner (`planBatch`) decides it, so `Heart.cardHold`, `inspect_scheduler` and the tick agree on the reason:
`error budget burned (SLO …): features yield to fixes` when a non-feature card takes the slot, `one feature at a time
while the error budget burns` when the limit holds it. A held feature reserves no file and never ages. The heart counts,
once per burn, the features that yielded and those that ran under the limit; the digest and `inspect_scheduler` show it.

## Consequences

- A burned budget never leaves boros idle: an eat with only features Ready keeps one running.
- Features may still add risk while the budget burns; the limit bounds it, and raising it trades safety for throughput.
- A feature can start in a slot left after the fixes picked in the same tick; it only yields the slot a fix takes.
