# 0083. An open circuit breaker is diagnosed, holds only its failing area, and picks its half-open try

- Status: accepted
- Date: 2026-12-12
- Supersedes: the open and half-open holds of [ADR 0068](0068-kill-switch-and-circuit-breakers.md) ("no new card
  starts" while open, "exactly one card" of any kind half-open), which [ADR 0081](0081-breaker-systemic-signal.md)
  kept. What opens a breaker (ADR 0081), the cool-downs, the kill switch and the remote-write gate stand.

## Context

Under ADR 0081 an open breaker only waits. It holds every new card of the project for its cool-down, then lets
whichever card starts first try. It never asks why the cards failed, so the systemic cause is still there when the
try runs. That cause might be a red main, a flaky test or CI that did not run. Meanwhile, cards that cannot touch the
failing code also wait.

## Decision

When a breaker opens on code failures, the heart diagnoses it at its next tick, in the background. It groups the
failures that opened it by signature: the failing test, or the jobs and steps when no test is named. It reads CI on
main's current commit and acts:

- main fails the same test: main's health incident opens (FIX-110) with its critical fix, and that fix is the
  breaker's one try, half-open at once;
- main is green and the same test failed on several cards: a FIX card naming the test is filed;
- CI did not run on main (infrastructure): the heart waits `safety.breakers.diagnosisRetryMinutes` and reads main
  again. It does the same, without a diagnosis yet, while main's CI is pending or cannot be read;
- anything else: the project's head is woken with the grouped failures.

A `breaker.opened` notification states the diagnosis and the action.

Once diagnosed, the hold is scoped to the failing area (`safety.breakers.scopedHold`, default on). The area is the
failing tests' files plus the failing cards' write scopes. A Ready card whose write scope cannot touch it starts; one
that can is held. With the setting off, or with no known area, every new card is held as before.

Half-open, the one try is the smallest low-risk Ready card that touches the failing area: smallest token budget,
then fewest write-scope entries, then oldest. When no such card is Ready, the first card that starts is the try, as
before. A bite that the open breaker refuses waits in the bite queue, and the tick starts it if its scope cannot touch
the area.

## Consequences

- A systemic failure gets an action without waiting for a person: an incident, a FIX card, a retry or the head.
- Work elsewhere in the project goes on while a breaker is open.
- The half-open try is the card most likely to prove the fix, not the first one picked.
- The breaker's kv entry (`safety.breaker.<project>`) keeps the opening failures, the area and the diagnosis. A
  breaker stored before this change loads with none of them, is not diagnosed and holds every card, as before.
