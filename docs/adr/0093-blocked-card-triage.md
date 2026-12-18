# 0093. Blocked cards are triaged from their status events

- Status: accepted
- Date: 2026-12-18
- Supersedes in part: [0040](0040-blocked-card-recovery.md) (a `review_exhausted` stop no longer waits for the
  digest) and [0069](0069-autopilot-escalation-ladder.md) (the ladder becomes the fallback after triage)
- Amends: [0053](0053-rescue-review-round.md) (after the rescue round, a card is retried with its open findings)

## Context

A card blocked for `review_exhausted` after its rescue round (boros#1243) had no automatic retry (ADR 0040). It
waited in the digest for the user, or for the escalation ladder's 2-hour grace (ADR 0069), even though the fix was on
record: the open findings. Principle 6, "a blocked card recovers by itself", and "audit instead of approval"
(ADR 0026) ask that boros act at once and explain itself afterwards.

## Decision

A consumer of `card.status_changed` events (`heart/blocked-triage.ts`, ADR 0072) triages every newly blocked card from
the stop that blocked it, read from the event and never from the card's current status or pending retry. It takes one
action per blocked occurrence:

- **Retry** on the card's branch, with an instruction quoting the open review findings and the criteria to check, for
  `review_exhausted` after the rescue round. The retry is scheduled as the card's ADR 0040 automatic retry after a
  backoff (5 minutes, tripled per further retry, at most an hour). At most 2 per card and cause, and 4 per card.
- **Split** with the replan routine when the stop shows the scope is too wide or the run hit the attempt cap. The first
  piece keeps the card's id and branch.
- **Escalate** once to the user, with the cause, the attempts and the options, for a one-way door in the stop reason
  (credentials, deleting data, publishing, payments, a force push) and when a bound is reached.
- **Defer** otherwise: ADR 0040 already planned a retry, the rescue round is still to come (ADR 0053), the cause is
  the ladder's, it is a cause triage does not retry yet (its ADR 0040 plan stands), or the card was blocked by hand.

The criteria reconciler (#1277) goes first: an occurrence it corrects is its own, and triage records nothing for it;
triage decides only once the reconciler's cursor passed the event. No action ever starts a card over from scratch.
Each one is written to the digest with its reason. One row per occurrence (`blocked_triage`, keyed by the event's
`seq`, written before acting) means a replay or a restart never acts twice. Events from before triage first ran on a
database are left to the ladder.

## Consequences

- A card whose review ended with findings open is back in Ready within minutes, with those findings in its brief.
- The ladder (ADR 0069) still climbs for a card triage escalated or deferred, after its grace.
- A retried `review_exhausted` card gets the fang's review rounds again, but never a second rescue round (ADR 0053).
- An eat stays on while a triage retry is pending, as for any automatic retry (FIX-207).
- Other causes (`ci_failed`, `stalled`…) join `RETRIED_CAUSES` in later cards, each with its own tests.
